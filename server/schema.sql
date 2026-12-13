CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  handle text NOT NULL,
  display_name text NOT NULL,
  password_hash text NOT NULL
);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_demo_bot boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_human_handle ON accounts (lower(handle)) WHERE NOT is_demo_bot;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_human_display_name ON accounts (lower(display_name)) WHERE NOT is_demo_bot;
DROP INDEX IF EXISTS accounts_handle;
DROP INDEX IF EXISTS accounts_display_name;
CREATE TABLE IF NOT EXISTS guest_sessions (
  token_hash text PRIMARY KEY,
  id uuid NOT NULL,
  name text NOT NULL,
  initials text NOT NULL,
  expires_at bigint NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS guest_sessions_name ON guest_sessions (lower(name));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS avatar_style smallint;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'accounts'::regclass AND conname = 'accounts_avatar_palette_range') THEN
    ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_avatar_style_check;
    ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_avatar_style_range;
    ALTER TABLE accounts ADD CONSTRAINT accounts_avatar_palette_range CHECK (avatar_style BETWEEN 0 AND 1191);
  END IF;
END
$$;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS registered_at bigint;
ALTER TABLE accounts ALTER COLUMN registered_at SET DEFAULT (extract(epoch FROM clock_timestamp()) * 1000)::bigint;

CREATE TABLE IF NOT EXISTS account_avatars (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  pixels bytea NOT NULL CHECK (octet_length(pixels) = 144),
  palette smallint NOT NULL DEFAULT 1 CHECK (palette = 1),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  operation_id uuid
);

CREATE TABLE IF NOT EXISTS avatar_reports (
  reporter_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  palette smallint NOT NULL,
  pixels bytea NOT NULL CHECK (octet_length(pixels) = 144),
  reason smallint NOT NULL CHECK (reason BETWEEN 0 AND 4),
  reported_at bigint NOT NULL,
  PRIMARY KEY (reporter_id, account_id, revision)
);
ALTER TABLE avatar_reports ADD COLUMN IF NOT EXISTS resolved_at bigint;
ALTER TABLE avatar_reports ADD COLUMN IF NOT EXISTS resolution text CHECK (resolution IN ('dismiss', 'replace', 'changed'));
ALTER TABLE avatar_reports ADD COLUMN IF NOT EXISTS resolved_by uuid;
CREATE INDEX IF NOT EXISTS avatar_reports_recent ON avatar_reports (reported_at);

CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions (expires_at);

CREATE TABLE IF NOT EXISTS friendships (
  first_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  second_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  requester_id uuid NOT NULL,
  accepted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (first_id, second_id),
  CHECK (first_id < second_id),
  CHECK (requester_id IN (first_id, second_id))
);
CREATE INDEX IF NOT EXISTS friendships_second ON friendships (second_id, first_id);

CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  started_at bigint NOT NULL,
  checkpoint_at bigint NOT NULL,
  sequence integer NOT NULL DEFAULT 0,
  ended_at bigint,
  checkpoint jsonb,
  report jsonb
);
CREATE INDEX IF NOT EXISTS open_matches ON matches (checkpoint_at) WHERE ended_at IS NULL;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS offline_owner_id uuid;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS server_from_round integer;
CREATE INDEX IF NOT EXISTS matches_table ON matches (id text_pattern_ops);
ALTER TABLE matches ADD COLUMN IF NOT EXISTS reward_actions_counted boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS match_seats (
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seat_id uuid NOT NULL,
  account_id uuid REFERENCES accounts(id),
  name text NOT NULL,
  starting boolean NOT NULL DEFAULT false,
  PRIMARY KEY (match_id, seat_id),
  UNIQUE (match_id, account_id)
);
CREATE INDEX IF NOT EXISTS match_seats_account ON match_seats (account_id, match_id);
ALTER TABLE match_seats ADD COLUMN IF NOT EXISTS guest_token_hash text;
ALTER TABLE match_seats ADD COLUMN IF NOT EXISTS departure text;
ALTER TABLE match_seats ADD COLUMN IF NOT EXISTS bot_alias boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS reaction_timings (
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  recorded_at bigint,
  PRIMARY KEY (match_id, account_id, ordinal)
);
CREATE INDEX IF NOT EXISTS reaction_timings_personal ON reaction_timings (account_id, duration_ms, recorded_at);
CREATE INDEX IF NOT EXISTS reaction_timings_duration ON reaction_timings (duration_ms);

INSERT INTO reaction_timings (match_id, account_id, ordinal, duration_ms)
SELECT m.id, s.account_id, 0, min(round((award->>'value')::numeric)::int)
FROM matches m JOIN match_seats s ON s.match_id = m.id JOIN accounts a ON a.id = s.account_id
CROSS JOIN LATERAL jsonb_array_elements(m.report->'awards'->'luckyLuke') AS award
WHERE m.ended_at IS NOT NULL AND NOT s.bot_alias AND NOT a.is_demo_bot AND award->'players'->>0 = s.seat_id::text
  AND NOT EXISTS (SELECT 1 FROM reaction_timings t WHERE t.match_id = m.id AND t.account_id = s.account_id)
GROUP BY m.id, s.account_id
ON CONFLICT (match_id, account_id, ordinal) DO NOTHING;

CREATE TABLE IF NOT EXISTS player_stats (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  rating integer NOT NULL DEFAULT 1500,
  matches integer NOT NULL DEFAULT 0,
  finished integer NOT NULL DEFAULT 0,
  interrupted integer NOT NULL DEFAULT 0,
  victories integer NOT NULL DEFAULT 0,
  rounds integer NOT NULL DEFAULT 0,
  round_wins integer NOT NULL DEFAULT 0,
  score_sum bigint NOT NULL DEFAULT 0,
  best_score integer,
  dutch integer NOT NULL DEFAULT 0,
  dutch_won integer NOT NULL DEFAULT 0,
  reactions integer NOT NULL DEFAULT 0,
  penalties integer NOT NULL DEFAULT 0,
  exchanges integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS player_stats_elo ON player_stats (rating DESC, account_id);
ALTER TABLE player_stats ADD COLUMN IF NOT EXISTS rn double precision NOT NULL DEFAULT 50;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'player_stats'::regclass AND conname = 'player_stats_rn_range') THEN
    LOCK TABLE player_stats IN ACCESS EXCLUSIVE MODE;
    ALTER TABLE player_stats DROP CONSTRAINT IF EXISTS player_stats_rn_check;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'player_stats'::regclass AND conname = 'player_stats_rn_range') THEN
      ALTER TABLE player_stats ADD CONSTRAINT player_stats_rn_range CHECK (rn BETWEEN 0 AND 100);
    END IF;
  END IF;
END $$;
ALTER TABLE player_stats ADD COLUMN IF NOT EXISTS rn_rounds integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS player_stats_rn ON player_stats (
  rn DESC, matches DESC, (CASE WHEN rounds = 0 THEN 0 ELSE round_wins::double precision / rounds END) DESC, account_id
);

CREATE TABLE IF NOT EXISTS rated_rounds (
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  number integer NOT NULL,
  scores jsonb NOT NULL,
  PRIMARY KEY (match_id, number)
);
ALTER TABLE rated_rounds ADD COLUMN IF NOT EXISTS rewards_counted boolean NOT NULL DEFAULT false;
ALTER TABLE rated_rounds ADD COLUMN IF NOT EXISTS extended_rewards_counted boolean NOT NULL DEFAULT false;
ALTER TABLE rated_rounds ADD COLUMN IF NOT EXISTS recorded_at bigint;
ALTER TABLE rated_rounds ADD COLUMN IF NOT EXISTS reward_actions jsonb;
ALTER TABLE rated_rounds ADD COLUMN IF NOT EXISTS display_names jsonb;
CREATE INDEX IF NOT EXISTS rated_rounds_rewards_pending ON rated_rounds (match_id, number) WHERE NOT rewards_counted;
CREATE INDEX IF NOT EXISTS rated_rounds_extended_rewards_pending ON rated_rounds (match_id, number) WHERE NOT extended_rewards_counted;
CREATE TABLE IF NOT EXISTS round_rating_entries (
  match_id text NOT NULL,
  number integer NOT NULL,
  at bigint NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  before_rn double precision NOT NULL,
  after_rn double precision NOT NULL,
  result_score smallint NOT NULL,
  PRIMARY KEY (match_id, number, account_id),
  FOREIGN KEY (match_id, number) REFERENCES rated_rounds(match_id, number) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS round_rating_account_time ON round_rating_entries (account_id, at DESC);

CREATE TABLE IF NOT EXISTS tournament_rating_entries (
  tournament_id text NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  at bigint NOT NULL,
  award smallint NOT NULL CHECK (award BETWEEN 1 AND 3),
  before_rn double precision NOT NULL CHECK (before_rn BETWEEN 0 AND 100),
  after_rn double precision NOT NULL CHECK (after_rn BETWEEN before_rn AND 100),
  PRIMARY KEY (tournament_id, account_id)
);
CREATE INDEX IF NOT EXISTS tournament_rating_account_time ON tournament_rating_entries (account_id, at DESC);

CREATE OR REPLACE VIEW rating_history AS
  SELECT account_id, at, before_rn, after_rn, match_id AS source, number FROM round_rating_entries
  UNION ALL
  SELECT account_id, at, before_rn, after_rn, tournament_id, 0 FROM tournament_rating_entries WHERE after_rn > before_rn;

CREATE TABLE IF NOT EXISTS reward_totals (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  category text NOT NULL,
  total bigint NOT NULL CHECK (total >= 0),
  PRIMARY KEY (account_id, category)
);

CREATE TABLE IF NOT EXISTS reward_badges (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  category text NOT NULL,
  tier smallint NOT NULL CHECK (tier >= 0),
  unlocked_at bigint NOT NULL,
  viewed_at bigint,
  historical boolean NOT NULL DEFAULT false,
  PRIMARY KEY (account_id, category, tier)
);
ALTER TABLE reward_badges ADD COLUMN IF NOT EXISTS match_id text;
ALTER TABLE reward_badges ADD COLUMN IF NOT EXISTS round_number integer;
ALTER TABLE reward_badges ADD COLUMN IF NOT EXISTS earned_threshold integer;
CREATE INDEX IF NOT EXISTS reward_badges_population ON reward_badges (category, tier);
ALTER TABLE player_stats ADD COLUMN IF NOT EXISTS reward_win_run smallint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rating_flags (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  opponent_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  last_seen bigint NOT NULL,
  PRIMARY KEY (account_id, opponent_id, kind)
);
CREATE TABLE IF NOT EXISTS rating_reports (
  reporter_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reported_at bigint NOT NULL,
  PRIMARY KEY (reporter_id, account_id)
);

CREATE TABLE IF NOT EXISTS account_matches (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  ended_at bigint NOT NULL,
  status text NOT NULL,
  rating integer,
  opponents jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (account_id, match_id)
);
CREATE INDEX IF NOT EXISTS account_matches_recent ON account_matches (account_id, ended_at DESC, match_id DESC);
CREATE INDEX IF NOT EXISTS account_matches_ratings ON account_matches (account_id, ended_at DESC) WHERE rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS account_matches_finished ON account_matches (account_id, ended_at DESC) WHERE status = 'finished';

CREATE TABLE IF NOT EXISTS rivalries (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  rival_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  played integer NOT NULL DEFAULT 0,
  wins integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, rival_id)
);
CREATE INDEX IF NOT EXISTS rivalries_frequency ON rivalries (account_id, played DESC, rival_id);
CREATE INDEX IF NOT EXISTS rivalries_wins ON rivalries (account_id, played DESC, rival_id) WHERE wins > losses;
CREATE INDEX IF NOT EXISTS rivalries_losses ON rivalries (account_id, played DESC, rival_id) WHERE losses > wins;
