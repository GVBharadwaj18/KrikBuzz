CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id text PRIMARY KEY,
  title text NOT NULL,
  team_a jsonb NOT NULL,
  team_b jsonb NOT NULL,
  status text NOT NULL DEFAULT 'live',
  cycle integer NOT NULL DEFAULT 1,
  sim_speed_ms integer NOT NULL DEFAULT 2500 CHECK (sim_speed_ms > 0)
);

CREATE TABLE balls (
  match_id text NOT NULL REFERENCES matches (id),
  -- integer, not bigint: the driver returns bigint as a string, and 2^31 balls is over 150 years of play.
  seq integer NOT NULL CHECK (seq > 0),
  cycle integer NOT NULL,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  over smallint NOT NULL,
  ball_in_over smallint NOT NULL,
  legal boolean NOT NULL,
  batter text NOT NULL,
  non_striker text NOT NULL,
  bowler text NOT NULL,
  runs_bat smallint NOT NULL DEFAULT 0,
  extras smallint NOT NULL DEFAULT 0,
  extra_type text CHECK (extra_type IN ('wd', 'nb', 'b', 'lb')),
  wicket jsonb,
  -- Innings totals after this ball.
  score_runs smallint NOT NULL,
  score_wkts smallint NOT NULL,
  legal_balls smallint NOT NULL,
  commentary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);

CREATE TABLE predictions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches (id),
  cycle integer NOT NULL,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  over smallint NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id),
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One prediction per fan per over. Its index also serves the per-over scoring lookup.
  UNIQUE (match_id, cycle, innings, over, user_id)
);

CREATE TABLE chat_messages (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches (id),
  user_id uuid NOT NULL REFERENCES users (id),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON chat_messages (match_id, created_at DESC);

CREATE TABLE innings_summaries (
  match_id text NOT NULL REFERENCES matches (id),
  cycle integer NOT NULL,
  innings smallint NOT NULL CHECK (innings IN (1, 2)),
  summary text NOT NULL,
  highlights jsonb NOT NULL,
  PRIMARY KEY (match_id, cycle, innings)
);

CREATE TABLE push_subscriptions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid REFERENCES users (id),
  endpoint text NOT NULL UNIQUE,
  keys jsonb NOT NULL
);
