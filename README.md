# Krikbuzz Live

A real-time cricket match centre. It replays real IPL finals ball by ball, with live scores, predictions, chat and AI commentary.

**Live:** https://krikbuzz-7vyq.onrender.com · **How it works:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.dev` | `cricket123` |
| Admin, on your own computer | `admin@krikbuzz.dev` | `change-me` (from `.env.example`) |

The live site has a different admin password, which is not published here. You can also sign up with any email address: none
is ever sent to it. An admin sees the match controls (pause, next ball, restart) above the score.

## Features

| | Feature | Status |
|---|---|---|
| M1 | Sign up, log in, fan and admin roles | Done |
| M2 | Live ball feed and a scoreboard that is right after every ball | Done |
| M3 | Every viewer gets each ball within 1 second, and a returning viewer gets every ball they missed, in order | Done |
| M4 | Predict the runs in an over: locks when the over starts, one per over, 10 or 3 points, live leaderboard | Done |
| M5 | Live chat, 5 messages per 10 seconds, AI moderation | Done |
| M6 | AI commentary on every ball, and Ask the match, which refuses what the data cannot answer | Done |
| M7 | Mobile-first page with loading, empty and error states, for keyboard and screen reader | Done |
| G1 | Several servers connected through Redis | Done. The live site runs one, as its free plan allows |
| G2 | AI innings summary with 3 highlights | Done |
| Bonus | Wicket alerts, even with the site closed | Done |
| Bonus | Installable app with an offline scorecard | Done |
| Bonus | Ask by voice, and hear the answer | Done, in browsers with speech recognition (not Firefox) |

On an iPhone, add the site to the home screen first to get wicket alerts.

## Run it

You need Node 22 and Docker.

```sh
cp .env.example .env
docker compose up -d     # Postgres on port 5433, Redis on 6380
npm install
npm run build
npm run dev              # http://localhost:3000
```

Tables and test logins are created at the first start. To work on the page, also run `npm run dev:web`.

Settings, all in [.env.example](.env.example):

| Setting | For | If it is missing |
|---|---|---|
| `DATABASE_URL` | Postgres | The server does not start |
| `JWT_SECRET` | Signing logins | The server does not start |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The admin login | No admin is created |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | AI. Gemini is the backup | The feed and prepared commentary still work. Ask answers only common questions, and chat uses the word filter alone |
| `REDIS_URL` | Running several servers | One server works without it |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Wicket alerts. Make a pair with `npx web-push generate-vapid-keys` | The alert button is hidden |
| `VAPID_SUBJECT` | A contact address for the push services | The live site's address is used |

To deploy, [render.yaml](render.yaml) describes the service on Render. The live site uses Neon for Postgres and Upstash for Redis.

## Test it

```sh
npm test                 # 159 tests. Needs docker compose up
npm run typecheck
npm run contract -- --url http://localhost:3000                    # the required API, from outside
npm run loadtest -- --url ws://localhost:3000/ws --clients 300     # every ball, in order, on time
```

GitHub Actions runs the typecheck, tests and build on every push, and Render deploys only if they pass. The contract check
signs up two fans named "Contract check", who stay in the database.

### Load test results, 27 December 2026

| Where | Viewers | Slowest ball | Reconnect after 10 seconds away |
|---|---|---|---|
| Live site, from a home connection | 50 | 0.8 s (99% within 0.2 s) | every missed ball, in order |
| One local server | 300 | under 0.3 s | every missed ball, in order |
| Two local servers and Redis | 300 on each | under 0.4 s | every missed ball, in order |

Delay is measured from the time stamped on the ball in the database until a viewer receives it. The clocks involved can only be compared to
about 0.1 seconds, so these are limits, not exact figures.

## Match data

The demo match replays the 2024, 2025 and 2026 IPL finals. They are finished matches, not live ones.

Contains information from [Cricsheet](https://cricsheet.org), which is made available under the
[ODC Attribution License](https://opendatacommons.org/licenses/by/1-0/).

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), under the
[SIL Open Font License](apps/web/public/archivo-LICENSE.txt).

## AI usage log

### In development

Tool: [Claude Code](https://claude.com/claude-code), working from a written plan, [PLAN.md](PLAN.md). Each phase has a
list of checks to pass before the next one starts.

| Stage | Claude Code | Author |
|---|---|---|
| Plan | Drafted the design, data model and phases from the brief | Set the limits: free services only, and a site that stays up through judging |
| Product | Suggested options and their costs | Chose real IPL finals over random balls, a match that plays only while watched, and Gemini as the backup to Groq |
| Code | Wrote most of the code, tests and documents | Asked for changes, including the redesign, the colours and the richer scorecard |
| Release | Prepared each change and ran the checks | Reviewed, committed and pushed every change |
| Operations | Checked the live site after deploys | Runs the hosting, database, Redis, AI and monitoring accounts, and holds the keys |

How its work was checked:

| Check | What it covers |
|---|---|
| 159 automated tests | The cricket engine, API, sockets, predictions and AI checks. CI runs them on every push, with real Postgres and Redis |
| `npm run contract` | Every endpoint and socket message the brief names, against a running server |
| `npm run loadtest` | 50 viewers on the live site: speed, and no ball missing after a reconnect |
| Failure tests | Cut and silent connections, server restarts, and Postgres or Redis going away |

Faults in the generated code that these checks found, now fixed and covered by the tests where noted:

| Fault | Fix |
|---|---|
| One malformed socket request stopped the whole server | The address is parsed safely and refused with 404 (tested) |
| After a silent network drop, the page took over 45 seconds to recover | The socket reconnects before anything else: about 20 seconds |
| A mistyped `REDIS_URL` stopped the server from starting | It logs a warning and runs without Redis |
| A pause or summary sent while a page was loading was lost | The server sends recent ones again on connect (tested) |

### In the product

| Job | Model | When |
|---|---|---|
| Commentary for all 669 balls, and 6 innings summaries | `gpt-oss-120b` on Groq, `gemini-3.5-flash-lite` as backup | Ahead of time, with `npm run prepare-ai` |
| Ask the match | `gpt-oss-120b`, then `gpt-oss-20b`, `qwen3.8-27b` and Gemini | Live, for questions our own code cannot answer |
| Chat moderation | `qwen3.8-27b`, then `gpt-oss-20b` and Gemini | Live, after a word filter |

No score or statistic comes from an AI. [ARCHITECTURE.md](ARCHITECTURE.md#how-the-ai-is-kept-from-inventing-numbers) explains the checks.
