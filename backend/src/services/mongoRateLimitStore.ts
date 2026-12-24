import { createHmac } from 'node:crypto'
import mongoose from 'mongoose'
import type { ClientRateLimitInfo, Options, Store } from 'express-rate-limit'

type CounterDocument = {
  _id: string
  namespace: string
  totalHits: number
  expiresAt: Date
}

type PenaltyDocument = {
  _id: string
  namespace: string
  level: number
  lastViolationBucket: number
  blockedUntil: Date
  expiresAt: Date
}

export class MongoRateLimitStore implements Store {
  readonly localKeys = false
  readonly prefix: string
  private windowMs = 60_000
  private limit = 0
  private readonly maxPenaltyMs = positiveIntegerSetting('RATE_LIMIT_PENALTY_MAX_MS', 6 * 60 * 60_000)
  private readonly penaltyResetMs = positiveIntegerSetting('RATE_LIMIT_PENALTY_RESET_MS', 24 * 60 * 60_000)

  constructor(private readonly namespace: string) {
    this.prefix = `mongo:${namespace}:`
  }

  init(options: Options) {
    this.windowMs = options.windowMs
    this.limit = typeof options.limit === 'number' ? options.limit : 0
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    let resetTime = this.getResetTime()
    const now = Date.now()
    const activePenalty = await this.getActivePenalty(key, now)
    if (activePenalty) {
      return { totalHits: this.limit + 1, resetTime: activePenalty.blockedUntil }
    }

    const collection = mongoose.connection.collection<CounterDocument>('rate_limit_counters')
    const filter = { _id: this.getId(key, resetTime), namespace: this.namespace }
    let document: CounterDocument | null
    try {
      document = await collection.findOneAndUpdate(
        filter,
        {
          $inc: { totalHits: 1 },
          $setOnInsert: { namespace: this.namespace, expiresAt: resetTime },
        },
        { upsert: true, returnDocument: 'after' },
      )
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      document = await collection.findOneAndUpdate(
        filter,
        { $inc: { totalHits: 1 } },
        { returnDocument: 'after' },
      )
    }

    if (!document) throw new Error('MongoDB did not return the updated rate limit counter.')
    if (this.limit > 0 && document.totalHits > this.limit) {
      const penalty = await this.recordViolation(key, resetTime, now)
      if (penalty.blockedUntil > resetTime) resetTime = penalty.blockedUntil
    }
    return { totalHits: document.totalHits, resetTime }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const resetTime = this.getResetTime()
    const document = await mongoose.connection
      .collection<CounterDocument>('rate_limit_counters')
      .findOne({ _id: this.getId(key, resetTime), namespace: this.namespace })

    return document ? { totalHits: document.totalHits, resetTime } : undefined
  }

  async decrement(key: string) {
    const resetTime = this.getResetTime()
    const collection = mongoose.connection.collection<CounterDocument>('rate_limit_counters')
    const id = this.getId(key, resetTime)
    await collection.updateOne(
      { _id: id, namespace: this.namespace, totalHits: { $gt: 1 } },
      { $inc: { totalHits: -1 } },
    )
    await collection.deleteOne({ _id: id, namespace: this.namespace, totalHits: { $lte: 1 } })
  }

  async resetKey(key: string) {
    const resetTime = this.getResetTime()
    await Promise.all([
      mongoose.connection
        .collection<CounterDocument>('rate_limit_counters')
        .deleteOne({ _id: this.getId(key, resetTime), namespace: this.namespace }),
      mongoose.connection
        .collection<PenaltyDocument>('rate_limit_penalties')
        .deleteOne({ _id: this.getPenaltyId(key), namespace: this.namespace }),
    ])
  }

  async resetAll() {
    await Promise.all([
      mongoose.connection
        .collection<CounterDocument>('rate_limit_counters')
        .deleteMany({ namespace: this.namespace }),
      mongoose.connection
        .collection<PenaltyDocument>('rate_limit_penalties')
        .deleteMany({ namespace: this.namespace }),
    ])
  }

  private getResetTime(now = Date.now()) {
    return new Date((Math.floor(now / this.windowMs) + 1) * this.windowMs)
  }

  private getId(key: string, resetTime: Date) {
    return `${this.namespace}:${resetTime.getTime()}:${this.getKeyHash(key)}`
  }

  private getPenaltyId(key: string) {
    return `${this.namespace}:${this.getKeyHash(key)}`
  }

  private getKeyHash(key: string) {
    const secret = process.env.JWT_SECRET
    if (!secret) throw new Error('JWT_SECRET is required for shared rate limiting.')
    return createHmac('sha256', secret).update(key).digest('hex')
  }

  private async getActivePenalty(key: string, now: number) {
    const penalty = await mongoose.connection
      .collection<PenaltyDocument>('rate_limit_penalties')
      .findOne({
        _id: this.getPenaltyId(key),
        namespace: this.namespace,
        blockedUntil: { $gt: new Date(now) },
        expiresAt: { $gt: new Date(now) },
      })
    return penalty
  }

  private async recordViolation(key: string, resetTime: Date, now: number) {
    const collection = mongoose.connection.collection<PenaltyDocument>('rate_limit_penalties')
    const filter = {
      _id: this.getPenaltyId(key),
      namespace: this.namespace,
      lastViolationBucket: { $ne: resetTime.getTime() },
    }
    const activeLevel = {
      $cond: [
        { $gt: [{ $ifNull: ['$expiresAt', new Date(0)] }, new Date(now)] },
        { $ifNull: ['$level', 0] },
        0,
      ],
    }
    const nextLevel = { $min: [{ $add: [activeLevel, 1] }, 16] }
    let penalty: PenaltyDocument | null
    try {
      penalty = await collection.findOneAndUpdate(
        filter,
        [
          {
            $set: {
              namespace: this.namespace,
              level: nextLevel,
              lastViolationBucket: resetTime.getTime(),
            },
          },
          {
            $set: {
              blockedUntil: {
                $add: [
                  new Date(now),
                  {
                    $min: [
                      {
                        $multiply: [
                          this.windowMs,
                          { $pow: [2, { $subtract: ['$level', 1] }] },
                        ],
                      },
                      this.maxPenaltyMs,
                    ],
                  },
                ],
              },
              expiresAt: {
                $add: [
                  {
                    $add: [
                      new Date(now),
                      {
                        $min: [
                          {
                            $multiply: [
                              this.windowMs,
                              { $pow: [2, { $subtract: ['$level', 1] }] },
                            ],
                          },
                          this.maxPenaltyMs,
                        ],
                      },
                    ],
                  },
                  this.penaltyResetMs,
                ],
              },
            },
          },
        ],
        { upsert: true, returnDocument: 'after' },
      )
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      penalty = await collection.findOne({ _id: filter._id, namespace: this.namespace })
    }

    if (!penalty) throw new Error('MongoDB did not return the rate limit penalty.')
    return penalty
  }
}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11_000
}

function positiveIntegerSetting(name: string, fallback: number) {
  const configured = process.env[name]?.trim()
  if (!configured) return fallback
  const value = Number(configured)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`)
  }
  return value
}
