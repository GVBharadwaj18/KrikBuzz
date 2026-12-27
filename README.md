# Krikbuzz Live

A real-time cricket match centre that replays real IPL finals ball by ball.

## Match data

The demo match replays the 2024, 2025 and 2026 IPL finals. They are finished matches, not live ones.

Contains information from [Cricsheet](https://cricsheet.org), which is made available under the
[ODC Attribution License](https://opendatacommons.org/licenses/by/1-0/).

## How AI is used

- **Numbers never come from the AI.** Our own code works out every score and statistic. The AI only puts them into words,
  and any text containing a number that is not in the match data is thrown away.
- **Commentary and innings summaries** are written by the AI ahead of time (`npm run prepare-ai`), because the matches are
  replays. Each commentary line is checked against what happened on that ball. A plain template is used if one is missing.
- **Ask the match** answers common questions with no AI. For others the AI sees only the match facts, and refuses if they
  do not hold the answer.
- **Chat moderation** is a word filter, then an AI check. If the AI is slow or down, the word filter decides alone.

Models run on Groq. When a model reaches its daily limit, another takes over, and Google's Gemini is the last backup.

## Running more than one server

Set `REDIS_URL` and start as many servers as you like on the same database. Redis carries balls, chat and leaderboards
between them, counts the chat and login limits across all of them, and holds the lock that picks the one server running
the match. If that server dies, another takes over within about 10 seconds and carries on from the last saved ball.

Redis is optional. Without it, or while it is down, each server keeps working: its viewers are served directly, missed balls
are filled in from the database, and the database allows each ball only once. The login limit is off while Redis is down.

## App features

- **Install and offline:** the site installs as an app. With no network it still opens, and shows the last score it saw.
- **Wicket alerts:** needs `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (make a pair with `npx web-push generate-vapid-keys`).
  Without them the button is hidden. On an iPhone, add the site to the home screen first.
- **Voice:** ask a question by speaking and hear the answer, in browsers with speech recognition (not Firefox).
