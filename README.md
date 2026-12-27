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
