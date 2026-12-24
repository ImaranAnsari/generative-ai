import 'dotenv/config'
import cors from 'cors'
import express from 'express'
import type { ErrorRequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import helmet from 'helmet'
import mongoose from 'mongoose'
import authRouter from './routes/auth.js'
import chatRouter from './routes/chat.js'
import conversationsRouter from './routes/conversations.js'
import { connectToDatabase } from './services/database.js'
import { MongoRateLimitStore } from './services/mongoRateLimitStore.js'

const openAiApiKey = process.env.OPENAI_API_KEY?.trim()
const groqApiKey = process.env.GROQ_API_KEY?.trim()
if (!openAiApiKey && !groqApiKey) {
  throw new Error(
    'Configure OPENAI_API_KEY or GROQ_API_KEY in backend/.env before starting the API.',
  )
}
if (openAiApiKey) process.env.OPENAI_API_KEY = openAiApiKey
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters.')
}

const app = express()
const port = Number(process.env.PORT ?? 3001)

function positiveIntegerSetting(name: string, defaultValue: number) {
  const configured = process.env[name]?.trim()
  if (!configured) return defaultValue
  const value = Number(configured)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`)
  }
  return value
}

const authRateLimitWindowMs = positiveIntegerSetting('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60_000)
const authRateLimitMax = positiveIntegerSetting('AUTH_RATE_LIMIT_MAX', 30)
const chatRateLimitWindowMs = positiveIntegerSetting('CHAT_RATE_LIMIT_WINDOW_MS', 60_000)
const chatRateLimitMax = positiveIntegerSetting('CHAT_RATE_LIMIT_MAX', 20)

app.set('trust proxy', 1)
app.use(helmet())
app.use(
  cors({
    origin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  }),
)
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok' })
})

app.use(
  '/api/auth',
  rateLimit({
    windowMs: authRateLimitWindowMs,
    limit: authRateLimitMax,
    store: new MongoRateLimitStore('auth'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many authentication requests. Please try again later.' },
  }),
  authRouter,
)

app.use('/api/conversations', conversationsRouter)
app.use(
  '/api/chat',
  rateLimit({
    windowMs: chatRateLimitWindowMs,
    limit: chatRateLimitMax,
    store: new MongoRateLimitStore('chat'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many chat requests. Please try again shortly.' },
  }),
  chatRouter,
)

const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  console.error('API request failed:', error instanceof Error ? error.name : 'Unknown error')
  if (response.headersSent) {
    next(error)
    return
  }
  response.status(500).json({ error: 'The server could not complete the request.' })
}
app.use(errorHandler)

await connectToDatabase()
const server = app.listen(port, () => console.log(`Chat API listening on port ${port}`))

let isShuttingDown = false
function shutdown(signal: NodeJS.Signals) {
  if (isShuttingDown) return
  isShuttingDown = true
  console.log(`Received ${signal}; draining API worker.`)

  const timeout = setTimeout(() => {
    server.closeAllConnections()
  }, Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS ?? 30_000))
  timeout.unref()

  server.close(() => {
    clearTimeout(timeout)
    void mongoose.disconnect().finally(() => process.exit(0))
  })
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
