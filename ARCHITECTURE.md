# Architecture

Krikbuzz Live is one Node process that serves the REST API, the WebSocket feed and the built React app. Postgres holds
everything that must survive. Redis is only needed to run more than one server.

```mermaid
flowchart TB
  subgraph Browser["Browser (React, installable)"]
    UI["Score, balls, predictions, chat, Ask"]
    Live["live.ts: connection + shared engine"]
    SW["Service worker + IndexedDB: offline scorecard"]
  end
  subgraph Server["Server (Fastify), one or more"]
    API["REST /api"]
    Hub["WebSocket hub /ws"]
    Sim["Ball simulator (leader only)"]
    AI["AI writer and Ask, with checks"]
  end
  UI --- Live
  UI --- SW
  Live -->|"last ball seen"| Hub
  UI --> API
  Sim -->|"1. save"| PG[(Postgres)]
  Sim -->|"2. publish"| Hub
  Sim -->|"3. afterwards"| AI
  API --> PG
  API --> AI
  Hub -->|"missed balls"| PG
  Hub <-->|"balls, chat, leaderboard"| Redis[(Redis)]
  Sim -->|"leader lock"| Redis
  AI --> LLM["Groq, then Gemini"]
  Sim -->|"wicket"| Push["Browser push services"]
```

| Code | What it does |
|---|---|
| `packages/shared` | Cricket engine: `applyBall(state, ball)` gives the next state. The server, the page and the tests all use it. |
| `apps/server/src/sim` | Replays three IPL finals, forever |
| `apps/server/src/ws/hub.ts` | Sends balls to viewers and replays missed ones |
| `apps/server/src/ai` | Commentary, summaries, Ask, and the checks on what the AI writes |
| `apps/server/src/redis.ts` | Messages between servers, and the leader lock |
| `apps/web/src/live.ts` | The page's connection: reconnects, fills gaps, checks the score |

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  matches ||--o{ balls : has
  matches ||--o{ predictions : on
  matches ||--o{ chat_messages : in
  matches ||--o{ innings_summaries : has
  users { uuid id PK
    citext email UK
    text role "fan or admin" }
  matches { text id PK
    int cycle "goes up with every new match"
    bool paused
    int sim_speed_ms }
  balls { text match_id PK
    int seq PK "never resets"
    int cycle
    int innings
    int over
    int score_runs "total after this ball"
    text commentary }
  predictions { int id PK
    int cycle
    int innings
    int over
    text bucket
    int points "null until scored" }
  innings_summaries { text match_id PK
    int cycle PK
    int innings PK
    jsonb highlights }
  push_subscriptions { int id PK
    text endpoint UK
    jsonb keys }
```

The database enforces the rules that matter, so they hold with any number of servers:

- `balls` has the primary key `(match_id, seq)`: a ball cannot be saved twice.
- `predictions` is unique on `(match_id, cycle, innings, over, user_id)`: one prediction per fan per over.
- `seq` never resets between matches, so `since=<seq>` always means the same thing. `cycle` says which match a ball is in.

## Life of a ball

1. The simulator locks the match row, works out the ball with the shared engine, and **saves** it.
2. It **publishes** the ball. The hub turns it into JSON once and sends it to every viewer.
3. Only then, and without holding up the next ball: commentary, wicket alerts, prediction scoring and innings summaries.

Saving comes first, so a ball a fan has seen can always be replayed. There is one loop and it waits for each save, so `seq`
has no holes. After a crash, the server rebuilds the state from the saved balls and carries on.

## Reconnecting without missing a ball

1. The page connects to `/ws?matchId=demo&since=<seq>`, naming the last ball it has.
2. The server starts **queueing** live balls for this viewer *before* it looks up the missed ones. A ball bowled during the
   lookup therefore waits in the queue and is not lost.
3. It sends every ball after `since`, from memory (the last 500) or from Postgres if the viewer was away longer.
4. It sends the queue, skipping any `seq` already sent. The viewer is now live.

The same steps run whenever the hub sees a jump in `seq`, for example when a message between servers was lost.

The page does not simply trust this. Each ball carries the total after it, and the page compares that with its own total. On
a gap or a mismatch it starts again from the server's record, so it never shows a wrong score. It retries with growing,
random waits, and treats 20 seconds of silence as a dead connection (the server speaks at least every 8). A device that wakes
from sleep checks this at once. After a short drop the page opens its socket first and reloads the match details second: a socket
always gets a new connection, while a request can be sent down an old one that died in the same drop.

Pauses and innings summaries have no `seq`. The hub keeps those of the last 15 seconds and sends them to every new connection, so
one sent between the page loading the match and its socket opening is not lost.

## Predictions

The prediction and the first ball of an over both lock the match row, so one has to wait for the other. A prediction is
either saved before the over starts or refused with 409. An exact bucket scores 10 points and a neighbouring one 3. Overs that end
early (all out, target reached, match restarted) are scored too. If scoring fails, the next over end scores both.

## How the AI is kept from inventing numbers

1. **Our code does the arithmetic.** It works out every score and statistic and writes them into a fact sheet.
2. **Common questions use no AI.** The score, top scorer and best bowler are answered straight from the state.
3. **For other questions the AI sees only the fact sheet**, and is told to return `null` if the answer is not there. The fan
   then gets a fixed refusal.
4. **Every reply is checked.** If it contains a number, in digits or words, that is not in the fact sheet, it is thrown
   away. After two failed tries the fan gets the refusal.
5. **Commentary has a further check**: a line that says "four" or "caught" must match what happened on that ball.

The number check has a limit: it proves that a number is in the fact sheet, not that the sentence uses it for the right player.
That is why the most common questions skip the AI.

Commentary and summaries for the three finals were written ahead of time with `npm run prepare-ai` and passed the same checks.
If one is missing, the server asks the AI live, with a short time limit, and falls back to a plain sentence.

## Several servers

- **Messages:** each server sends to its own viewers directly and passes the message to the others through Redis.
- **One simulator:** a lock in Redis, held for 8 seconds and renewed every 3, picks the server that runs the match. When that
  server was killed in testing, another took over in 7.1 seconds with no ball missing.
- **Limits** on chat, login and Ask are counted in Redis, across all servers.
- **If Redis fails**, each server carries on alone. Limits are counted per server, missed balls come from Postgres, and the
  primary key on `balls` stops two simulators from saving the same ball.

## Trade-offs

| Choice | Why | What it costs |
|---|---|---|
| Real finals replayed, not random balls | Believable cricket, and scores can be checked against real scorecards | Someone who knows the match knows the result |
| The match plays only while someone is watching, and for 5 minutes after | Free database hours last until judging ends | An unwatched match stands still. It starts again as soon as someone connects. A page lets go after 10 minutes in the background or an hour untouched, and the server ends any connection after 2 hours; a page in use reconnects and misses nothing |
| Commentary written ahead of time | No daily limit can stop it, and every line was checked | It cannot react to the crowd or the chat |
| If the AI is down, chat goes through the word filter alone | A provider's outage should not close the chat | Cleverly worded abuse can get through meanwhile |
| Login tokens (JWT) with no list of cancelled ones | No database lookup on every request | A stolen token works until it expires, at most 12 hours |
| Save, then publish | A ball that was seen is never lost | Each ball waits for one database write |
| One process for the API, sockets and simulator | One free server, one deploy | They share one CPU, and can only be scaled together |
| Leaderboard worked out when needed | Always right, with nothing to keep in step | Gets slower as predictions pile up |

## What breaks first with 100,000 fans

The largest test so far had 300 viewers on one local server process, so what follows is reasoning, not measurement.

1. **Sending the balls.** One process does all the sending on one CPU core. A ball is a few hundred bytes, so 100,000 viewers
   means tens of megabytes for every ball. *Fix:* more servers behind the load balancer. The Redis link already
   supports this. After that, move the sockets to a dedicated service, away from the API.
2. **Everyone reconnecting at once**, after a deploy or a network failure. Missed balls mostly come from memory, but each page
   also loads the match, chat and leaderboard from Postgres. *Fix:* the page already spreads its retries randomly. Next, keep
   those three replies in memory for a second or two, so 100,000 requests become a few queries.
3. **Chat.** Every message goes to every fan, and each one needs an AI check. *Fix:* split fans into rooms, and check messages
   in batches.
4. **The leaderboard**, added up from all predictions after every over. *Fix:* keep running totals in a Redis sorted set.
5. **Ask.** The AI's free daily limit would be gone in minutes. *Fix:* reuse an answer for the same question on the same ball,
   and pay for a larger limit.
6. **Wicket alerts** are sent from the simulator's process, 100 at a time. *Fix:* a queue with its own workers.

Commentary is not on this list: it is written once per ball, however many people read it.
