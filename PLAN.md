# Krikbuzz Live: Project Plan & Architecture

## Context
This is a hackathon build: a real-time cricket match centre. Submissions close Sun 27 Dec, 11:59 PM IST, about 2 days and 4 hours from now. The repo is empty (greenfield). The graders run automated contract tests against fixed endpoints, a load test (50 WS clients, every ball within 1 s), and a walkthrough with three questions: reconnect replay, how the AI is kept from inventing stats, and what breaks at 100k fans. The goal is to score full marks on every mandatory item, then G1 and G2, plus all three bonuses (PWA offline, wicket push, voice ask).

**Decisions made:** TypeScript monorepo (React+Vite PWA, Node+Fastify, native `ws`) · Postgres (Neon) + Redis (Upstash) · backend on Render free, kept awake by an external pinger (it sleeps when idle, which would stop the live match) · Groq LLM · all 3 bonuses.

---

## 1. What makes this outstanding (the differentiators)
1. **One shared cricket engine** (`packages/shared`): a pure `applyBall(state, ball)` reducer used by the simulator, the server scoreboard, the client and the tests. The scoreboard is correct to the ball because client and server run the exact same code. Heavily unit-tested.
2. **Gap-free realtime by design**: subscribe-then-replay with seq dedup, an in-memory ring buffer to absorb reconnect storms, and client-side gap detection that self-heals through REST. Demoable live: toggle airplane mode, come back, watch the missed balls replay in order.
3. **"Numbers never come from the LLM"**: stats are computed deterministically into a fact sheet. The LLM only phrases them. A **post-validator** checks that every number in the AI's output exists in the fact sheet, or else the answer is rejected or refused. This is the strongest possible answer to the "how do you stop it inventing stats" question.
4. **AI never blocks the feed**: a ball is published first and its commentary arrives later as a separate WS message, with a template fallback when the LLM is slow or down.
5. **Measured, not claimed**: a load-test script (`npm run loadtest`) runs 50 to 500 clients and prints p50/p95/p99 ball latency from server timestamps. The results go in the README.
6. **Real horizontal scale (G1)**: 2 instances behind the load balancer, Redis pub/sub fan-out, and a leader lock so exactly one simulator runs.
7. **Product polish**: mobile-first, skeleton loaders, empty and error states, a connection-status pill ("Live · Reconnecting · Catching up 12 balls"), ARIA live region for wickets, keyboard navigable.

---

## 2. Architecture

```
                 ┌──────────────────────── Browser (React PWA) ────────────────────────┐
                 │ Scoreboard · Ball feed · Predict · Leaderboard · Chat · Ask (voice)  │
                 │ shared applyBall() · lastSeq in IndexedDB · Service Worker (offline) │
                 └───────────────┬───────────────────────────────┬──────────────────────┘
                         HTTPS REST /api/*               WSS /ws?matchId=demo&since=N
                                 │                               │
                    ┌────────────▼───────── Load balancer ───────▼────────────┐
          ┌─────────┴──────────┐                                  ┌───────────┴────────┐
          │ Instance A          │                                  │ Instance B          │
          │ Fastify API + WS Hub│◄──── Redis pub/sub ─────────────►│ Fastify API + WS Hub│
          │ ring buffer (500)   │      channel match:{id}          │ ring buffer (500)   │
          │ [Simulator LEADER]  │      leader lock key             │ (standby simulator) │
          └───┬──────────┬──────┘                                  └──────┬──────────────┘
              │          │  async jobs (commentary, scoring, summary, push)
              │          └──────────────► Groq LLM (commentary · ask · moderation · summary)
              ▼
          Postgres (users, balls, predictions, chat, summaries, push_subs)
```

**Ball lifecycle (the hot path, <50 ms target):**
1. The simulator tick (every 2.5 s ±, under the 3 s limit) computes the next ball with the shared engine.
2. One transaction: `INSERT balls (match_id, seq=last+1, …)` + update the `match_state` snapshot. `PK(match_id, seq)` guarantees uniqueness and order.
3. `PUBLISH match:demo <json>` to Redis. Each instance's hub receives it, pushes it to the ring buffer, and **serializes once** and sends the same string to every local socket.
4. Fire-and-forget: commentary job → LLM (1.5 s timeout) → `UPDATE balls SET commentary` → publish `{type:"commentary", seq, text}`. On timeout or error a template line is used ("Kohli drives, FOUR!").
5. When the ball completes an over, a scoring job runs. When it ends an innings, a summary job runs. On a wicket, a push job runs.

**Reconnect protocol (M3, the walkthrough answer):**
- The client keeps `lastSeq` in memory and IndexedDB, then connects with `/ws?matchId=demo&since=lastSeq`.
- Server: (1) register the socket in a *buffering* state so live balls are queued and not lost; (2) fetch missed balls with `seq > since` from the ring buffer, or from Postgres if older than the buffer; (3) send them in order; (4) flush the queue, dropping anything `seq <= lastSent`; (5) switch to live. The result is no gap and no duplicate, strictly increasing.
- Client: if an incoming `seq !== lastSeq+1` it calls `GET /balls?since=lastSeq` to fill the gap (belt and braces). Reconnect uses exponential backoff with jitter, which stops a thundering herd.
- Heartbeat ping/pong every 25 s drops dead sockets. A slow consumer (`bufferedAmount` above 1 MB) is terminated, and it then reconnects and replays.

**Failure handling: ball N's update is lost or late when ball N+1 is bowled**
- *DB write of N fails:* the simulator is a single sequential loop, so N+1 is never computed until N commits (it retries N with backoff). The next ball is always derived from committed state, so there is never a hole in `seq`.
- *Commit ok, publish lost or a socket drops:* Postgres is the source of truth. A client receiving N+1 while holding N-1 sees the jump, buffers N+1, backfills N via `GET /balls?since=N-1`, then applies them in order. A dead socket reconnects with `since` and replays.
- *Late or out-of-order arrival:* the client applies only `seq === lastSeq+1`, holds any later seqs until the gap fills, and drops `seq <= lastSeq`, so applying a ball twice does nothing.
- *Score self-heals:* every ball message carries the full score snapshot (runs, wkts, overs, run rate). The client checks its reducer output against the snapshot and resyncs from `GET /matches/:id` on a mismatch, so a missed ball can never leave a wrong score on screen.
- *Prediction lock race:* the lock is enforced by the server inside the insert transaction (no ball of that over yet), not by the UI. If the over's first ball commits first, the prediction gets a 409 "locked" even when the fan's screen still showed it open.
- *Over-end scoring job fails:* scoring is idempotent (`WHERE points IS NULL`), and each over end also re-scores any unscored completed over, so a missed run is picked up by the next one.
- *Late commentary:* it is keyed by `seq`, so it attaches to the right ball whenever it arrives.

**Demo match loop:** match id `demo` replays three real IPL finals (2024, 2025, 2026) ball by ball, from Cricsheet data. Innings 1 → innings 2 → result → 20 s break → next **cycle** (`matches.cycle++`) with the next final, then round again. It plays only while someone is watching (a WebSocket open, or a REST poll in the last minute), so an idle site lets Neon sleep. `seq` keeps increasing forever across cycles (never reset), and balls carry `cycle` and `innings`.

**Simulator leadership (G1):** a Redis `SET sim:demo:leader <instanceId> NX PX 10000`, renewed every 3 s. The holder runs the simulator. If it dies, the other instance takes over within about 10 s and resumes from the last DB seq. Without Redis (local dev) it falls back to an in-process bus.

---

## 3. Data model (Postgres)
| Table | Key columns |
|---|---|
| `users` | id uuid, email citext unique, password_hash (argon2/bcrypt), name, role `fan|admin`, created_at |
| `matches` | id text pk (`demo`), title, team_a/team_b jsonb (XIs), status, cycle int, sim_speed_ms |
| `balls` | **PK(match_id, seq bigint)**, cycle, innings, over, ball_in_over, legal bool, batter, non_striker, bowler, runs_bat, extras, extra_type (wd/nb/b/lb), wicket jsonb null, score_runs, score_wkts, legal_balls (snapshot after ball), commentary text null, created_at |
| `predictions` | id, match_id, cycle, innings, over, user_id, bucket (`0-5|6-10|11+`), points int null, created_at · **UNIQUE(match_id,cycle,innings,over,user_id)** |
| `chat_messages` | id, match_id, user_id, text, created_at (blocked messages are not stored, or are stored with a flag for the audit) |
| `innings_summaries` | match_id, cycle, innings, summary, highlights jsonb[3] |
| `push_subscriptions` | id, user_id null, endpoint unique, keys jsonb |

Indexes: `balls(match_id, seq)` (the PK covers it), `predictions(match_id,cycle,innings,over)`, `chat_messages(match_id, created_at desc)`. Migrations are plain SQL files run on boot (no ORM, so the SQL stays visible in the walkthrough). Use `postgres` (porsager) or `pg`.

---

## 4. API & WS contract (exact names kept)
| Endpoint | Notes |
|---|---|
| `GET /api/health` | `{status:"ok"}` (also checks the DB ping in `/api/health?deep=1`) |
| `POST /api/auth/signup` `{email,password,name}` | always role `fan`. Returns `{token,user}`. 409 on a duplicate email |
| `POST /api/auth/login` | `{token,user}`. 401 on bad credentials |
| `GET /api/matches` | list with the current score snapshot |
| `GET /api/matches/:id` | full scorecard (batting/bowling cards from the shared engine) *(extra)* |
| `GET /api/matches/:id/balls?since=<seq>` | `{balls:[…]}` ordered by seq asc, every ball after seq (paged internally, capped) |
| `POST /api/matches/:id/predictions` `{innings,over,bucket}` | auth. 201 / 409 duplicate / 423 or 409 locked / 400 invalid |
| `GET /api/matches/:id/leaderboard` | `{leaderboard:[{userId,name,points,rank}]}` |
| `GET/POST /api/matches/:id/chat` `{text}` | auth. 201 / **429** rate limit / **422** moderated |
| `POST /api/matches/:id/ask` `{question}` | `{answer}` (+ `sources` facts used) |
| `POST /api/matches/:id/simulate` | **admin only** (403 for a fan): `{action: pause|resume|speed|next|reset}` |
| `POST /api/push/subscribe` | bonus |

**WS messages** (server → client, all JSON): `ball` (`type`, `seq`, ball fields, `score{runs,wkts,overs:"12.3",runRate}`, `ts`) · `commentary {seq,text}` · `chat` · `leaderboard` · `prediction_window {innings,over,status:open|locked}` · `summary` · `hello {latestSeq, snapshot}`. Only `ball` messages carry the ball `seq`, so the tests filtering on `type==="ball"` see a clean increasing stream.

Auth: JWT HS256 Bearer, 12 h expiry, payload `{sub, role}`. The role is checked server-side by a `requireRole('admin')` preHandler. The admin is seeded from env (`ADMIN_EMAIL/ADMIN_PASSWORD`). Every body is validated with Zod at the boundary. Login is rate-limited (`@fastify/rate-limit`). Helmet and CORS are restricted to the web origin.

---

## 5. Feature designs

**M2 Scoreboard:** in the shared engine, overs = `floor(legal/6).(legal%6)`. Wides and no-balls are not legal and add an extra. Run rate = runs / (legal/6), with 2 decimals. Strike rotates on odd runs (including running byes) and at the end of the over. Batting and bowling cards, extras, fall of wickets, partnership, and required rate in innings 2 are all derived by the reducer.

**M4 Predictions:**
- Window: the prediction for over `N` (innings `I`, current cycle) is accepted only while **no ball of over N has been bowled**, checked against `match_state` inside the insert transaction (`INSERT … WHERE NOT EXISTS (ball of over N)`). The window opens as soon as over N-1 starts. A WS `prediction_window` event drives the UI countdown and lock.
- One per fan per over: the DB UNIQUE constraint gives a 409. This is race-proof without app locks.
- Scoring when over N completes (on its 6th legal ball): actual bucket from the runs in that over (including extras). One set-based `UPDATE predictions SET points = CASE exact→10, adjacent bucket→3, else 0`. Then the leaderboard is recomputed (SQL `SUM … GROUP BY`, cached in Redis for 1 s) and a `leaderboard` message is broadcast. Idempotent: it only updates rows where `points IS NULL`.
- "Next one" means the adjacent bucket: 0-5↔6-10 and 6-10↔11+ score 3, while 0-5↔11+ scores 0. Documented as an assumption.

**M5 Chat:** pipeline is auth → Zod (1 to 280 chars) → **rate limit** with a sliding window of 5 per 10 s per user (Redis `ZSET` per user; in-memory when there's no Redis) → 429 with `Retry-After` → **moderation**: a cheap local blocklist and regex first (instant 422), then a Groq classifier returning `{allowed:boolean, reason}` with JSON mode and an 800 ms timeout → 422 if blocked. If the LLM fails, the blocklist verdict stands (fail-open after the blocklist, documented as a trade-off) → insert → broadcast.

**M6a Commentary:** the prompt gets only the ball JSON (batter, bowler, runs, extra, wicket, over.ball, score), with the instruction "one line, ≤20 words, use only the given facts, no stats". Async, never awaited on the hot path. Template fallback. The output passes the number validator (only numbers present in the ball JSON are allowed).

**M6b Ask the match (grounded):**
1. Build a **fact sheet** from the DB through the shared engine: top scorers, each batter's R(B) 4s 6s SR, bowler figures, extras, FoW, partnerships, current/required run rate, last N balls, innings summaries. All of it is deterministic.
2. Intent fast-path: common questions (top scorer, score, best bowler, required rate) are answered **without the LLM** by templates over the fact sheet.
3. Otherwise Groq gets the system prompt "Answer only from FACTS JSON. If the facts don't contain the answer, reply exactly: `I can't answer that from this match's data.`" plus FACTS plus the question. Temperature 0.
4. **Post-validator**: extract every number in the answer and check each against the fact sheet values. On any unknown number, retry once and then refuse. Prompt-injection guard: the question is delimited and treated as data, and off-topic or unsafe questions are refused.
5. Answer cache keyed by `(normalizedQuestion, latestSeq)`, which protects the LLM quota under load.

**G2 Innings summary:** at the end of an innings the fact sheet goes to the LLM, which returns JSON `{summary, highlights[3]}`. The output is number-validated, stored, broadcast as `summary`, and shown as a card.

**Bonus:**
- **PWA offline:** `vite-plugin-pwa` gives an app-shell precache. The last scorecard and ball feed are persisted to IndexedDB, and the `GET /matches/:id` and `/balls` responses are network-first falling back to cache. An offline banner reads "Showing last known score as of 14.2". It's installable with a manifest and icons.
- **Wicket push:** `web-push` with VAPID keys in env and an opt-in bell button. The wicket job sends to all subscriptions (batched, with 410 cleanup). The service worker shows the notification and deep-links to the match.
- **Voice Ask:** the Web Speech API `SpeechRecognition` fills the question, `speechSynthesis` reads the answer, and an aria-pressed mic button hides itself when the browser doesn't support it. No backend change.

---

## 6. Repo layout
```
krikbuzz/
  package.json (npm workspaces), .env.example, docker-compose.yml (pg + redis for local)
  packages/shared/   src/engine.ts (applyBall, scorecard, buckets), types.ts, schemas.ts (zod), numbers.ts (validator)
  apps/server/       src/index.ts, routes/{auth,matches,predictions,chat,ask,simulate,push}.ts,
                     ws/hub.ts, sim/simulator.ts, sim/leader.ts, bus.ts (redis|local),
                     ai/{groq.ts,commentary.ts,ask.ts,moderation.ts,summary.ts}, db/{migrations/*.sql,index.ts}
                     test/{contract/*.test.ts, unit/*.test.ts}
  apps/web/          src/{pages,components,hooks/useMatchSocket.ts,lib/api.ts}, sw via vite-plugin-pwa
  scripts/loadtest.ts  (N ws clients → latency percentiles, reconnect check)
  README.md, ARCHITECTURE.md
```
The web build is served statically by the Fastify server (one origin, so no CORS or WS-URL issues and one deploy). This can optionally move to Vercel later.

---

## 7. Execution phases (about 52 h)

**Rules:**
- Each phase builds on the one before and ends with a **gate**: checks that must pass before the next phase starts. If a gate fails, the bug is in that phase's code, because everything before it already passed.
- Each phase ends with a commit (`phase-N: …`), so `git diff phase-(N-1)..phase-N` shows exactly what changed.
- Run the full test suite at every gate. If an earlier phase's test breaks, stop and fix it first.

| # | Phase | When | Est. |
|---|---|---|---|
| 0 | Repo & skeleton | Day 1 | 1 h |
| 1 | Deploy pipeline (early) | Day 1 | 1 h |
| 2 | Database & migrations | Day 1 | 1 h |
| 3 | Cricket engine (pure) | Day 1 | 2.5 h |
| 4 | Simulator + ball storage + REST feed | Day 1 | 2 h |
| 5 | WebSocket hub + reconnect replay | Day 1 | 2.5 h |
| 6 | Auth & roles | Day 1 | 1.5 h |
| 7 | Predictions & leaderboard | Day 1–2 | 2.5 h |
| 8 | Fan chat (rate limit; moderation stub) | Day 2 | 1.5 h |
| 9 | AI layer | Day 2 | 4 h |
| 10 | Web UI | Day 2 | 6 h |
| 11 | Scale-out (G1) | Day 2 | 1.5 h |
| 12 | Bonuses | Day 2–3 | 3 h |
| 13 | Hardening, docs, submit | Day 3 | 4 h |

---

### Phase 0: Repo & skeleton
- **Build:**
  - `git init` and npm workspaces with `apps/server`, `apps/web`, `packages/shared`.
  - TypeScript config, vitest, eslint.
  - `docker-compose.yml` for local Postgres and Redis.
  - `.env.example`, and `.gitignore` covering `.env`.
  - Fastify serving `GET /api/health` → `{status:"ok"}`.
  - GitHub Actions running lint and tests.
- **Gate:**
  - [ ] `npm run dev` starts and `curl localhost:3000/api/health` returns `{"status":"ok"}`.
  - [ ] `npm test` runs one trivial test and passes.
  - [ ] `docker compose up` brings up Postgres and Redis.
  - [ ] CI is green on GitHub.
- **If broken, check:** workspace linking (`npm run typecheck`), tsconfig path aliases, port conflicts.

### Phase 1: Deploy pipeline (early, so deploy problems never surface on the last day)
- **Build:**
  - Create the Neon database, Upstash Redis and the Render service.
  - Put the env vars in Render.
  - Production build: compile the server and serve the web build as static files.
- **Gate:**
  - [ ] `https://<app>/api/health` returns ok in an incognito window.
  - [ ] Pushing to main triggers an auto-deploy.
  - [ ] No secrets are committed (`git log -p | grep -i key` is clean).
- **If broken, check:** the Render build and start commands, the `PORT` env var, Node version, SSL mode in the Neon connection string.

### Phase 2: Database & migrations
- **Build:**
  - The SQL migration runner, run on boot.
  - All 7 tables, with the PK and UNIQUE constraints.
  - Seed the `demo` match with two XIs and the admin user from env.
- **Gate:**
  - [ ] Boot on an empty database creates the tables, and a second boot is a no-op.
  - [ ] Inserting a duplicate `(match_id, seq)` fails, and so does a duplicate prediction.
  - [ ] `/api/health?deep=1` pings the database.
- **If broken, check:** migration order, an existing `migrations` table, connection pool size on Neon.

### Phase 3: Cricket engine (pure, no I/O)
- **Build:** in `packages/shared/engine.ts`:
  - `applyBall(state, ball)`, `scorecard(state)`, `oversString`, `runRate`, `bucketOf(runs)` and `scorePrediction(pred, actual)`.
  - `toBall(state, delivery)`, which turns a recorded delivery into a full ball. (Random matches are now only a test generator.)
- **Gate:** unit tests cover:
  - [ ] Wides and no-balls don't count as legal balls; overs read `0.6 → 1.0`; run rate is right.
  - [ ] Strike rotates on odd runs and at the end of the over; a wicket brings in the next batter; the innings ends at 10 wickets or 20 overs; a chase ends when the target is passed.
  - [ ] Buckets: 5 → `0-5`, 6 → `6-10`, 11 → `11+`. Points: exact = 10, adjacent = 3, `0-5` vs `11+` = 0.
  - [ ] A whole simulated match runs with no exceptions, and its totals equal the sum of its balls.
- **If broken:** the tests point straight at the function, since there's no database or network yet.

### Phase 4: Simulator + ball storage + REST feed
- **Build:**
  - The simulator loop, ticking every 2.5 s.
  - One transaction per ball: insert the ball and update the snapshot.
  - Retry with backoff on failure, and don't move to the next ball until the current one is saved.
  - The cycle loop: innings 1, innings 2, a break, then a new cycle.
  - An in-process event bus.
  - `GET /api/matches` and `GET /api/matches/:id/balls?since=`.
- **Gate:**
  - [ ] After 30 s there are about 12 balls, and `seq` is consecutive with no gaps (SQL check).
  - [ ] `?since=5` returns only `seq > 5`, in ascending order.
  - [ ] Restarting the server resumes from the last `seq` with no duplicates.
  - [ ] Killing the database mid-run pauses the simulator, and it resumes when the database comes back. No hole in `seq`.
  - [ ] The match loops into cycle 2.
- **If broken, check:** the simulator loop (is it sequential, awaiting each save?), transaction scope, how the resume point is read.

### Phase 5: WebSocket hub + reconnect replay
- **Build:**
  - `/ws?matchId&since`.
  - Subscribe and buffer, replay from the ring buffer or database, flush with dedup, then go live.
  - Serialize each message once.
  - Heartbeat, and disconnect slow consumers.
  - `scripts/loadtest.ts`.
- **Gate:**
  - [ ] `wscat` receives `{"type":"ball","seq":…}` about every 2.5 s.
  - [ ] Connecting with `since=0` receives every ball in strict order, then live ones, with no gap or duplicate.
  - [ ] Load test, 50 clients: every client gets every ball and p99 latency is under 1 s.
  - [ ] Load test reconnect: disconnect 10 s, reconnect with `since`, and the exact missed seqs arrive in order.
- **If broken, check:** the race between replay and live (log seq on both paths), `bufferedAmount`, proxy idle timeouts on Render.

### Phase 6: Auth & roles
- **Build:**
  - Signup (always a fan) and login, using bcrypt and JWT.
  - An `authenticate` hook and `requireRole('admin')`.
  - `POST /simulate` (pause, resume, speed, next, reset).
  - Zod validation and the login rate limit.
- **Gate:** contract tests:
  - [ ] Signup and login return `{token,user}`; a duplicate email gets 409; a bad password gets 401; a body trying to set `role:"admin"` is ignored.
  - [ ] `/simulate` returns 401 with no token, 403 for a fan and 200 for the admin; pause really stops the balls.
- **If broken, check:** the JWT secret is loaded, the order of the hooks, whether the role comes from the token or the database.

### Phase 7: Predictions & leaderboard
- **Build:**
  - `POST /predictions`, which locks inside the insert transaction.
  - The scoring job at the end of each over, idempotent, and it also catches up on earlier unscored overs.
  - `GET /leaderboard`.
  - WS `prediction_window` and `leaderboard` messages.
- **Gate:**
  - [ ] Predicting the next over works, and a second prediction for it gets 409.
  - [ ] Predicting an over that has started gets locked, including when the request races the over's first ball.
  - [ ] After the over, points are 10, 3 or 0 as expected, and the leaderboard updates live over WS.
  - [ ] Forcing the scoring job to fail once means the next over end scores both overs.
- **If broken, check:** which cycle and innings the server resolves the request to, how the actual bucket is computed (it includes extras), whether the job is triggered on the 6th legal ball.

### Phase 8: Fan chat
- **Build:**
  - `POST/GET /chat` and a WS `chat` broadcast.
  - The sliding-window rate limit (5 per 10 s).
  - The blocklist moderator behind a `moderate()` interface. The LLM plugs in at Phase 9.
- **Gate:**
  - [ ] A message shows up in a second WS client within 1 s.
  - [ ] The 6th message within 10 s gets 429 with `Retry-After`, and messages work again after the window.
  - [ ] A blocklisted word gets 422 and is not broadcast.
- **If broken, check:** the rate-limit key (per user, not per IP), clock units (ms vs s).

### Phase 9: AI layer (Groq)
- **Build, in this order:**
  1. The Groq client with a timeout, plus the number validator in shared (unit-tested).
  2. Commentary: async after the publish, template fallback, `commentary` WS message.
  3. LLM moderation behind the existing `moderate()`.
  4. The fact sheet, intent fast path, LLM answer and validator for `POST /ask`.
  5. The innings summary (G2).
- **Gate:**
  - [ ] With `GROQ_API_KEY` removed, balls still flow on time and commentary uses the templates.
  - [ ] Ball-to-client latency is the same with the AI on and off (load test).
  - [ ] Abuse that dodges the blocklist (for example a creative insult) gets 422.
  - [ ] "Who is the top scorer?" matches a SQL check; "What's the weather?" and "How many sixes did Kohli hit in 2019?" are refused.
  - [ ] Validator test: an answer with an invented number is rejected.
  - [ ] An innings end produces a summary with exactly 3 highlights, and every number in it is real.
- **If broken, check:** the LLM call is not awaited on the ball path, the timeout values, what the fact sheet contains (log it), the validator's number regex (decimals, overs like "12.3").

### Phase 10: Web UI
- **Build:**
  - Login and signup.
  - The match page: scoreboard, ball feed with commentary, prediction card with a countdown and lock, leaderboard, chat, Ask box and summary card.
  - The `useMatchSocket` hook: seq ordering, gap backfill, a snapshot check and reconnect with backoff.
  - The connection pill.
  - Loading, empty and error states; ARIA live region; keyboard focus; a 360 px layout.
- **Gate:**
  - [ ] On a phone-sized screen, every panel works with no horizontal scroll.
  - [ ] Airplane mode on for 20 s, then off: the pill shows "Catching up N balls" and the score matches the server.
  - [ ] Keyboard alone can predict, chat and ask; the screen reader announces wickets.
  - [ ] Lighthouse accessibility score is 90 or above.
- **If broken, check:** the socket hook in isolation (log the seq stream), stale closures in React state, the API base URL.

### Phase 11: Scale-out (G1)
- **Build:**
  - A Redis bus implementation (same interface as the in-process bus).
  - The simulator leader lock.
  - Rate-limit and leaderboard cache moved to Redis.
  - Two local instances behind shared Redis (Render free allows only one; upgrade the plan to run 2 live).
- **Gate:**
  - [ ] Two local instances on different ports: a client on each gets identical seq streams.
  - [ ] Only one instance runs the simulator; killing it makes the other take over within about 10 s with no seq gap.
  - [ ] Chat sent through instance A reaches clients on B, and the rate limit holds across both.
  - [ ] The load test still passes with 2 instances.
- **If broken, check:** Redis subscriber vs publisher connections (they must be separate), lock TTL and renewal, Upstash TLS URL.

### Phase 12: Bonuses
- **Build:** PWA (manifest, service worker, IndexedDB scorecard, offline banner) → wicket push (VAPID, subscribe, send on wicket, 410 cleanup) → voice ask (Web Speech API).
- **Gate:**
  - [ ] Installable; with the network off, a reload still shows the last scorecard and the banner.
  - [ ] Subscribing and then forcing a wicket (admin `next`) delivers a notification.
  - [ ] Speaking "who is the top scorer" in Chrome fills the box and the answer is read aloud; the mic button is hidden in Firefox.
- **If broken, check:** service worker scope and caching rules, VAPID key pair mismatch, HTTPS (both need it).

### Phase 13: Hardening, docs, submit
- **Build:**
  - Full contract and failure test pass against production.
  - README (setup, env, test logins, feature status, load-test numbers, AI usage log).
  - ARCHITECTURE.md (diagram, data model, trade-offs, 100k answer).
  - A gitleaks scan; make the repo public.
  - The 3-line summary.
- **Gate:**
  - [ ] Every checkbox in sections 7 and 10 is ticked against the **live** URL.
  - [ ] An incognito walkthrough on a real phone.
  - [ ] Endpoint names diffed against the brief.
  - [ ] Submitted by **6 PM IST on 27 Dec** (6 h buffer).

Commit small and often with meaningful messages, since commits are graded.

---

## 8. Walkthrough answers (prepared)
- **Reconnect:** subscribe-buffer → replay `seq>since` from the ring buffer or DB → flush deduped by seq → live. The client also detects gaps and backfills through REST.
- **AI not inventing stats:** numbers are computed deterministically, the LLM only phrases them, there is a post-validator on every number, an exact refusal string, temperature 0, and common questions are answered with no LLM at all.
- **What breaks first at 100k fans:** (1) **reconnect storms** after a deploy or network blip hit Postgres with replay queries, mitigated by the ring buffer, jittered backoff and a snapshot plus tail replay; (2) the **per-node socket count** and the cost of the fan-out send loop, around 20 to 50k sockets per Node process, so scale out behind Redis and later move to a dedicated edge/pub-sub layer (e.g. Centrifugo/Ably) or sharded channels; (3) **chat** volume turns unreadable and expensive to moderate, so shard into rooms and sample; (4) **LLM quota** for Ask, so cache by `(question, seq)`, fast-path intents and rate-limit per user. Commentary costs one LLM call per ball no matter how many fans, so it isn't the bottleneck.

---

## 9. Docs required
- **README.md:** setup, `.env.example` (DATABASE_URL, REDIS_URL, JWT_SECRET, GROQ_API_KEY, ADMIN_EMAIL/PASSWORD, VAPID keys, WEB_ORIGIN), test logins (fan and admin), a feature status table (M1–M7, G1, G2, bonuses), load-test results, an AI usage log.
- **ARCHITECTURE.md:** the diagram above, data model, ball lifecycle, reconnect protocol, AI guardrails, trade-offs (fail-open moderation after the blocklist, JWT without a revocation list, a single Postgres writer, seq never resets), 100k-fan scaling.

---

## 10. Verification
- `npm test`: vitest unit tests (engine: legal balls, overs, run rate, strike rotation, extras; bucket scoring; rate limiter; number validator) plus contract tests (supertest + `ws` against an ephemeral pg) covering every required endpoint, status codes, 403 on simulate for a fan, double prediction 409, locked prediction rejected, chat 429 on the 6th message, 422 on abuse.
- Failure tests: drop one WS message on purpose (a test hook) and check that the client backfills in order; deliver N+1 before N and check the score is the same; submit a prediction for over N after its first ball and expect 409; force the scoring job to fail and check the next over end scores both overs.
- `npm run loadtest --url wss://<live>/ws --clients 50`: asserts every client got every ball, max latency under 1 s, and that a forced disconnect then reconnect with `since` gets the exact missed seqs in order.
- Manual: incognito on a phone, signup → predict → watch the lock and score → chat → ask "who is the top scorer?" and "what's the weather?" (must refuse) → airplane mode → offline scorecard → back online catch-up → wicket push.
- Pre-submit: `gitleaks`/`git log -p` secret scan, repo public, live link checked in incognito, the endpoint names diffed against the brief.
