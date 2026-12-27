-- A forgotten pause ends by itself, so the demo match is always live.
ALTER TABLE matches ADD COLUMN paused_at timestamptz;
