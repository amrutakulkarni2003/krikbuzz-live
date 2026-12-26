# Architecture

## Diagram
```text
+---------------------------+        HTTP (REST)         +------------------------------+
|   Mobile-first Web UI     | <------------------------> |  Express API                 |
|   (public/index.html/js)  |  /api/auth, /api/matches   |  - auth + role checks        |
|   - scoreboard/feed       |  /predictions /chat /ask   |  - predictions/chat/ask      |
|   - predictions/leaderboard|                            |  - admin simulate            |
|   - chat / Ask the match  |        WS /ws?matchId&since|  - serves static frontend    |
+-------------+-------------+ <------------------------> +---------------+--------------+
              |  WS: type=ball(seq...), chat,                    |         |
              |  prediction, commentary_update                   |         |
              |  reconnect sends since=<lastSeq>                 |         |
              |                                                  v         v
              |                                        +---------+--+  +---+-------------------+
              |                                        |  WS Hub    |  |  SQLite (node:sqlite) |
              |                                        | match rooms|  | users, matches, balls |
              |                                        | fan-out    |  | predictions, chat     |
              |                                        +-----+------+  +----------+------------+
              |                                              ^                    ^
              |                                              | persist+broadcast  |
              |                                        +-----+--------------------+--+
              |                                        |  Ball Simulator (demo)      |
              |                                        |  generates 1 ball / 3s      |
              |                                        |  loops forever, updates seq |
              |                                        +-----+-----------------------+
              |                                              |
              |                                              | async (non-blocking)
              |                                              v
              |                                        +-----+-----------------------+
              +--------------------------------------> | Optional LLM (OpenAI-compat)|
                                                       | commentary / moderation /   |
                                                       | Ask fallback (data-grounded)|
                                                       +-----------------------------+
```

## Data model (SQLite)
- `users`: `id`, `email` (unique), `password_hash`, `name`, `role` (`fan`|`admin`)
- `matches`: `id` (text, demo=`demo`), teams, venue, status, `current_innings`, batting/bowling team
- `balls`: `id`, `match_id`, `seq` (unique per match), innings/over/ball, `legal_ball`, batsman/bowler, runs/extras/wicket, totals (`total_runs`, `total_wickets`, `overs_text`, `run_rate`), `summary`, `commentary`
- `predictions`: `id`, `match_id`, `user_id`, `innings`, `over`, `bucket` (`0-5|6-10|11+`), `runs_actual`, `points`, `scored`; unique `(match_id,user_id,innings,over)`
- `chat_messages`: `id`, `match_id`, `user_id`, `user_name`, `text`, `created_at`

Key indexes: `balls(match_id,seq)`, `chat_messages(match_id,id)`.

## Realtime & reconnect
- Simulator writes each delivery to `balls` with next integer `seq`, then broadcasts `{type:"ball", seq, ...}` to all WS clients in the match room.
- Client stores last `seq` (localStorage) and reconnects to `/ws?matchId=demo&since=<lastSeq>`.
- Server replays `SELECT * FROM balls WHERE match_id=? AND seq>? ORDER BY seq ASC` in order, sends `replay_done`, then keeps socket in room for live balls.

## Consistency rules
- Scoreboard derived from stored ball rows (legal balls count for overs/RR).
- Prediction accepted only before first legal ball of target over; unique constraint prevents double prediction; scored on over completion (10 exact, 3 adjacent).
- Chat: per-user per-match sliding window (5/10s) => 429; moderation blocks abuse => 422.
- Signup always defaults to `fan`; admin role requires matching `ADMIN_KEY` (no implicit first-user admin).
- `POST /api/matches/:id/simulate` requires Bearer auth + admin role.

## AI grounding / guardrails
- Commentary: rule-based line from ball data immediately; optional LLM rewrites asynchronously by `seq` (never blocks feed).
- Ask-the-match: deterministic DB-first answers for score/top scorer/wickets/run rate/last ball/sixes/fours. LLM fallback (if configured) receives compact JSON built from stored data only and is instructed to never invent numbers and refuse unknowns.
- Moderation: LLM classifier when configured, heuristic fallback otherwise.

## Trade-offs
- **SQLite (single node)**: simple/persistent; write contention limits scale. At 100k fans move to Postgres + replicas.
- **In-process WS hub**: low-latency fan-out but single-instance. G1 path: Redis pub/sub + shared WS layer.
- **In-process simulator**: keeps demo always-live; production would use separate ingest worker.
- **Polling + WS hybrid**: WS for sub-second balls; periodic HTTP refresh for leaderboard/match consistency.
- **LLM optional/fallback**: avoids hard dependency and hallucinated stats.
- **What breaks first at 100k fans**: single-node WS memory/CPU and SQLite pressure; fix with horizontal WS gateways, Redis/pub-sub, Postgres, CDN/static split, backpressure.
