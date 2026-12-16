CREATE TABLE IF NOT EXISTS weekly_tournaments (
  id text PRIMARY KEY,
  start_at bigint NOT NULL UNIQUE,
  end_at bigint,
  config jsonb NOT NULL,
  phase smallint NOT NULL DEFAULT 0 CHECK (phase BETWEEN 0 AND 3),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cancelled', 'finished')),
  standings jsonb NOT NULL DEFAULT '[]',
  podium jsonb NOT NULL DEFAULT '[]'
);
ALTER TABLE weekly_tournaments ALTER COLUMN end_at DROP NOT NULL;
ALTER TABLE weekly_tournaments ADD COLUMN IF NOT EXISTS rescues jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS tournament_players (
  tournament_id text NOT NULL REFERENCES weekly_tournaments(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  phase smallint NOT NULL DEFAULT 0 CHECK (phase BETWEEN 0 AND 2),
  withdrew boolean NOT NULL DEFAULT false,
  rescued boolean NOT NULL DEFAULT false,
  phases jsonb NOT NULL DEFAULT '[0]',
  PRIMARY KEY (tournament_id, account_id)
);

CREATE TABLE IF NOT EXISTS tournament_attempts (
  id uuid PRIMARY KEY,
  tournament_id text NOT NULL,
  account_id uuid NOT NULL,
  phase smallint NOT NULL CHECK (phase BETWEEN 0 AND 2),
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 20),
  bots smallint NOT NULL CHECK (bots BETWEEN 1 AND 5),
  status text NOT NULL CHECK (status IN ('active', 'normal', 'abandoned', 'disconnected', 'closing', 'incident')),
  started_at bigint NOT NULL,
  changed_at bigint NOT NULL,
  due_at bigint,
  ended_at bigint,
  disconnected_at bigint,
  version integer NOT NULL DEFAULT 1,
  state jsonb,
  result jsonb,
  FOREIGN KEY (tournament_id, account_id) REFERENCES tournament_players(tournament_id, account_id)
);
ALTER TABLE tournament_players ADD COLUMN IF NOT EXISTS qualifications jsonb NOT NULL DEFAULT '{}';
ALTER TABLE tournament_attempts ADD COLUMN IF NOT EXISTS manual_paused_at bigint;
CREATE UNIQUE INDEX IF NOT EXISTS tournament_one_active ON tournament_attempts (account_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS tournament_one_counted ON tournament_attempts
  (tournament_id, account_id, phase, number) WHERE status <> 'incident';
CREATE INDEX IF NOT EXISTS tournament_phase_attempts ON tournament_attempts (tournament_id, phase, account_id);
CREATE INDEX IF NOT EXISTS tournament_due_attempts ON tournament_attempts (due_at) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS tournament_local_permits (
  id uuid PRIMARY KEY,
  tournament_id text NOT NULL,
  account_id uuid NOT NULL,
  phase smallint NOT NULL CHECK (phase BETWEEN 0 AND 2),
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 20),
  device_key text NOT NULL,
  token text NOT NULL,
  received_at bigint,
  official boolean,
  journal jsonb,
  outcome text CHECK (outcome IN ('normal', 'abandoned', 'disconnected')),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'received', 'official', 'late', 'invalid')),
  result jsonb,
  UNIQUE (tournament_id, account_id, phase, number),
  FOREIGN KEY (tournament_id, account_id) REFERENCES tournament_players(tournament_id, account_id)
);
CREATE INDEX IF NOT EXISTS tournament_local_received ON tournament_local_permits (tournament_id, phase, number, received_at)
  WHERE status = 'received';
ALTER TABLE tournament_local_permits ADD COLUMN IF NOT EXISTS cancelled_at bigint;

CREATE TABLE IF NOT EXISTS tournament_pilot_grants (
  id uuid PRIMARY KEY,
  expires_at bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS tournament_events (
  tournament_id text NOT NULL REFERENCES weekly_tournaments(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  event_key text NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at bigint NOT NULL,
  viewed_at bigint,
  PRIMARY KEY (tournament_id, account_id, event_key)
);
CREATE INDEX IF NOT EXISTS tournament_events_account ON tournament_events (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tournament_awards (
  tournament_id text NOT NULL,
  account_id uuid NOT NULL,
  category text NOT NULL,
  earned_at bigint NOT NULL,
  PRIMARY KEY (tournament_id, account_id, category),
  FOREIGN KEY (tournament_id, account_id) REFERENCES tournament_players(tournament_id, account_id)
);

CREATE TABLE IF NOT EXISTS tournament_medals (
  account_id uuid PRIMARY KEY REFERENCES accounts(id),
  tournament_id text NOT NULL REFERENCES weekly_tournaments(id),
  place smallint NOT NULL CHECK (place BETWEEN 1 AND 3)
);

CREATE TABLE IF NOT EXISTS tournament_reward_epoch (
  version integer PRIMARY KEY,
  tournament_id text NOT NULL REFERENCES weekly_tournaments(id)
);
ALTER TABLE tournament_reward_epoch ALTER COLUMN tournament_id DROP NOT NULL;
ALTER TABLE tournament_reward_epoch ADD COLUMN IF NOT EXISTS released_at bigint;

CREATE TABLE IF NOT EXISTS tournament_reward_totals (
  account_id uuid NOT NULL REFERENCES accounts(id),
  category text NOT NULL CHECK (category IN ('rounds', 'semifinals', 'finals', 'podiums', 'victories')),
  total bigint NOT NULL CHECK (total > 0),
  PRIMARY KEY (account_id, category)
);

DO $$
BEGIN
  INSERT INTO tournament_reward_epoch (version, released_at)
  VALUES (4, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
  ON CONFLICT DO NOTHING;
  IF FOUND THEN
    DELETE FROM tournament_awards;
    DELETE FROM tournament_events WHERE kind = 'badge';
    UPDATE tournament_attempts SET result = result - 'tournamentBadge' WHERE result ? 'tournamentBadge';
    -- The outgoing Render process may still read this table while traffic switches.
    IF to_regclass('tournament_round_rewards') IS NOT NULL THEN
      DELETE FROM tournament_round_rewards;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS tournament_classic_stats (
  account_id uuid PRIMARY KEY REFERENCES accounts(id),
  rounds integer NOT NULL,
  wins integer NOT NULL,
  score_sum bigint NOT NULL,
  best_score integer NOT NULL,
  dutch integer NOT NULL,
  dutch_won integer NOT NULL,
  reactions integer NOT NULL,
  penalties integer NOT NULL,
  exchanges integer NOT NULL
);
