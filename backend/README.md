# Chat API

Express and TypeScript API for the chat app. Mongoose models store users,
conversations, and messages. Controllers implement registration, login,
account-scoped history, and streamed OpenAI Responses API output; route modules
map HTTP endpoints to controllers.

## Setup

```sh
npm install
cp .env.example .env
```

Set at least one of `OPENAI_API_KEY` or `GROQ_API_KEY`, `MONGODB_URI`, and a
random `JWT_SECRET` with at least 32 characters in `.env`. Add `TAVILY_API_KEY`
to enable optional web search from the chat composer. Mongoose connects to the database named by
`MONGODB_DATABASE` (defaults to `generative_ai`). Start MongoDB separately,
then run:

```sh
npm run dev
```

The API listens on port `3001` by default. `GET /api/health` checks that the API
is running. Authentication endpoints are `POST /api/auth/register`,
`POST /api/auth/login`, and `GET /api/auth/me`. Authenticated endpoints include
`GET /api/conversations`, `GET /api/conversations/:id`, and `POST /api/chat`.
Chat replies use Server-Sent Events with `start`, `delta`, `done`, and `error`
events. Chat requests accept a `message` and optional `conversationId`; the API
loads the latest 30 saved messages for model context.

`OPENAI_MODEL`, `GROQ_MODEL`, `PORT`, `CORS_ORIGIN`, `MONGODB_DATABASE`,
`API_WORKERS`, `CLUSTER_SHUTDOWN_TIMEOUT_MS`, and
`WORKER_SHUTDOWN_TIMEOUT_MS` can be customized through environment variables.
The cluster starts one worker per CPU available to Node.js by default. Set
`API_WORKERS` to an integer from 1 to 128 to choose a worker count. The
supervisor restarts crashed workers with a capped backoff and gracefully drains
workers during shutdown. OpenAI is preferred when its key is configured; failed
requests fall back to Groq when `GROQ_API_KEY` is set. The default Groq model is
`openai/gpt-oss-20b`.

Clustering uses all cores on one host; it does not by itself guarantee 10,000
requests per second. Benchmark with the target hardware and workload, and scale
multiple instances behind a load balancer as needed. Each worker opens its own
MongoDB connection pool, and the built-in in-memory rate limiters are per
worker, so production multi-instance deployments need capacity planning and a
shared rate-limit store or gateway.
Never expose provider keys or the JWT secret to frontend code or commit `.env`.

Backend code is organized under `src/models` (Mongoose schemas),
`src/controllers` (request handling), and `src/routes` (endpoint wiring).
