# Krikbuzz Live

Real-time cricket match centre for a live demo match (`id: demo`) with scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat, and grounded "Ask the match" AI.

## Setup
1. Install Node.js 24+.
2. Install deps:
   ```bash
   npm install
   ```
3. Create env file:
   ```bash
   copy .env.example .env
   ```
4. Start:
   ```bash
   npm start
   ```
5. Open `http://localhost:3000` (works in incognito). The simulator auto-starts and emits 1 ball every 3 seconds for match `demo`.

## .env.example
See `.env.example`.
- `PORT` - server port
- `JWT_SECRET` - JWT signing secret
- `ADMIN_KEY` - key required to sign up as admin (`role:"admin"`)
- `LLM_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` - optional OpenAI-compatible key
- `LLM_BASE_URL`, `LLM_MODEL` - optional overrides

Without LLM keys, the app still works (rule-based commentary, heuristic moderation, deterministic grounded Ask answers).

## Test logins
No seeded passwords in repo. Create users:
- Fan (UI signup) or:
  ```bash
  curl -X POST http://localhost:3000/api/auth/signup -H "Content-Type: application/json" -d "{\"email\":\"fan@example.com\",\"password\":\"secret1\",\"name\":\"Fan User\"}"
  ```
- Admin (server enforces role with key):
  ```bash
  curl -X POST http://localhost:3000/api/auth/signup -H "Content-Type: application/json" -d "{\"email\":\"admin@example.com\",\"password\":\"secret1\",\"name\":\"Admin\",\"role\":\"admin\",\"adminKey\":\"krikbuzz-admin\"}"
  ```
Use returned `token` as `Authorization: Bearer <token>`.

## Feature status
| Feature | Status |
|---|---|
| M1 Auth + roles (fan/admin, server-enforced) | Done |
| M2 Live feed, seq balls, scorecard (runs/wickets/overs legal-only/RR) | Done |
| M3 Realtime WS fan-out + reconnect replay by `since` | Done |
| M4 Predictions (lock/start, 1 per fan/over, 10/3 scoring, leaderboard) | Done |
| M5 Fan chat (realtime, 5/10s limit, AI moderation 422) | Done |
| M6 AI commentary (async, ball-data only) + grounded Ask (no invented numbers) | Done |
| M7 Responsive mobile UI, loading/empty/error, keyboard/a11y basics | Done |
| G1 Redis pub/sub multi-instance hub | Not done |
| G2 AI innings summary (3 highlights at innings end) | Not done |
| Bonus (push/PWA offline/voice) | Not done |

## Required endpoints / contract
- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` `{email,password,name}` -> `{ "token": "...", "user": {...} }`
- `POST /api/auth/login` `{email,password}` -> `{ "token": "...", "user": {...} }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ "balls": [...] }`
- WebSocket `/ws?matchId=<id>&since=<seq>` -> ball messages `{ "type":"ball", "seq": <increasing int>, ... }`
- `POST /api/matches/:id/predictions` `{innings, over, bucket}` (`0-5|6-10|11+`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}` -> `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` (admin only)

## Deployment
`render.yaml` and `Procfile` deploy a persistent Node web service:
1. Push this repo to GitHub (public).
2. On Render, choose **Blueprint** and point at the repo; set `ADMIN_KEY` and optionally `OPENAI_API_KEY` / `GROQ_API_KEY` / `GEMINI_API_KEY`.
3. Attach a persistent disk mounted at `/app/data` so SQLite survives restarts.
4. Verify `/api/health` returns `{ "status": "ok" }` and open the app in an incognito window.

## Test / verification log
Run: `npm test`

Latest local result (2026-12-26): 5/5 passed
- health contract
- signup/login contract
- matches and balls contract (`/api/matches`, `/api/matches/demo/balls?since=0`, seq order)
- ask contract
- roles enforced on server (fan signup cannot simulate; adminKey signup can)

Manual smoke also verified: WS `/ws?matchId=demo&since=0` receives `type:"ball"` messages with numeric increasing `seq` and `replay_done`; chat rate-limit/moderation and prediction lock/scoring paths exercised.

## AI usage log
- Used AI coding assistant (opencode) to scaffold project structure, boilerplate UI/API, and draft docs.
- Reviewed/adjusted contract-critical behavior: required endpoint shapes, WS replay by `since`, admin-only simulate, prediction lock/uniqueness/scoring, chat rate limit/moderation status codes, and async commentary (non-blocking).
- AI features in product: optional LLM for per-ball commentary enrichment, chat moderation, and Ask fallback; all grounded by stored ball/match data. Without LLM key, deterministic fallbacks keep core behavior working.
