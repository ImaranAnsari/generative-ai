import 'dotenv/config'
import cluster, { type Worker } from 'node:cluster'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

const workerEntry = fileURLToPath(
  new URL(import.meta.url.endsWith('.ts') ? './index.ts' : './index.js', import.meta.url),
)

function getWorkerCount() {
  const configured = process.env.API_WORKERS?.trim()
  if (!configured) return availableParallelism()

  const count = Number(configured)
  if (!Number.isInteger(count) || count < 1 || count > 128) {
    throw new Error('API_WORKERS must be an integer between 1 and 128.')
  }
  return count
}

if (!cluster.isPrimary) {
  throw new Error('The cluster entry point must be started as the primary process.')
}

const workerCount = getWorkerCount()
const shutdownTimeoutMs = Number(process.env.CLUSTER_SHUTDOWN_TIMEOUT_MS ?? 35_000)
const workers = new Set<Worker>()
let shuttingDown = false
let restartAttempts = 0
let shutdownTimer: NodeJS.Timeout | undefined

cluster.setupPrimary({ exec: workerEntry })
console.log(`Starting ${workerCount} API worker(s) on port ${process.env.PORT ?? 3001}`)

function startWorker() {
  if (shuttingDown) return

  const worker = cluster.fork()
  workers.add(worker)
  const stableTimer = setTimeout(() => {
    restartAttempts = 0
  }, 60_000)
  stableTimer.unref()

  worker.once('exit', (code, signal) => {
    clearTimeout(stableTimer)
    workers.delete(worker)
    if (shuttingDown) {
      if (workers.size === 0 && shutdownTimer) clearTimeout(shutdownTimer)
      return
    }

    restartAttempts += 1
    const delayMs = Math.min(1_000 * 2 ** Math.min(restartAttempts - 1, 5), 30_000)
    console.error(
      `API worker ${worker.process.pid} exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}); restarting in ${delayMs}ms.`,
    )
    const restartTimer = setTimeout(startWorker, delayMs)
    restartTimer.unref()
  })

  worker.once('listening', (address) => {
    const port = typeof address === 'object' && address ? address.port : process.env.PORT ?? 3001
    console.log(`API worker ${worker.process.pid} listening on port ${port}`)
  })
}

function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`Received ${signal}; stopping API workers.`)

  if (workers.size === 0) {
    process.exit(0)
  }

  shutdownTimer = setTimeout(() => {
    for (const worker of workers) worker.kill('SIGKILL')
  }, shutdownTimeoutMs)
  shutdownTimer.unref()

  for (const worker of workers) worker.kill('SIGTERM')
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

for (let index = 0; index < workerCount; index += 1) startWorker()
