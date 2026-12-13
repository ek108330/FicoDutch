// The archives identify players by seat. Only the obsolete account link is removed.
async function retireBotAccounts(db) {
  return db.transaction(async (tx) => {
    const protectedAccounts = async () => (await tx.query(`
      SELECT 1 FROM pg_constraint WHERE conrelid = 'accounts'::regclass AND conname = 'accounts_humans_only'
    `)).rows.length > 0;
    if (await protectedAccounts()) return null;
    await tx.query("LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE");
    if (await protectedAccounts()) return null;
    const { rows } = await tx.query("SELECT id FROM accounts WHERE is_demo_bot");
    const ids = rows.map(({ id }) => id);
    let archives = 0;
    if (ids.length) {
      await tx.query(`
        CREATE OR REPLACE FUNCTION pg_temp.detach_bot_report(payload jsonb, bot_ids text[])
        RETURNS jsonb LANGUAGE sql STABLE STRICT AS $$
          SELECT CASE WHEN jsonb_typeof(payload->'players') = 'array'
            THEN jsonb_set(payload, '{players}', COALESCE((
              SELECT jsonb_agg(CASE WHEN player->>'accountId' = ANY(bot_ids)
                THEN (player - 'accountId') || '{"botAlias": true}'::jsonb
                ELSE player END ORDER BY ordinal)
              FROM jsonb_array_elements(payload->'players') WITH ORDINALITY AS entries(player, ordinal)
            ), '[]'::jsonb)) ELSE payload END
        $$
      `);
      const saved = await tx.query(`
        UPDATE matches m SET
          report = CASE WHEN jsonb_typeof(m.report->'table') = 'object'
            THEN jsonb_set(pg_temp.detach_bot_report(m.report, $1), '{table}', pg_temp.detach_bot_report(m.report->'table', $1))
            ELSE pg_temp.detach_bot_report(m.report, $1) END,
          checkpoint = CASE WHEN jsonb_typeof(m.checkpoint->'table') = 'object'
            THEN jsonb_set(pg_temp.detach_bot_report(m.checkpoint, $1), '{table}', pg_temp.detach_bot_report(m.checkpoint->'table', $1))
            ELSE pg_temp.detach_bot_report(m.checkpoint, $1) END
        WHERE EXISTS (
          SELECT FROM jsonb_array_elements(
            COALESCE(m.report->'players', '[]'::jsonb) || COALESCE(m.report->'table'->'players', '[]'::jsonb) ||
            COALESCE(m.checkpoint->'players', '[]'::jsonb) || COALESCE(m.checkpoint->'table'->'players', '[]'::jsonb)
          ) AS entry(player) WHERE player->>'accountId' = ANY($1::text[])
        )
      `, [ids]);
      archives = saved.rowCount ?? saved.affectedRows;
      await tx.query(`
        UPDATE account_matches h SET opponents = (
          SELECT jsonb_agg(CASE WHEN bot.id IS NOT NULL THEN (opponent - 'id') ||
            jsonb_build_object('id', COALESCE(s.seat_id, bot.id), 'name', COALESCE(s.name, bot.display_name), 'bot', true)
            ELSE opponent END ORDER BY ordinal)
          FROM jsonb_array_elements(h.opponents) WITH ORDINALITY AS entries(opponent, ordinal)
          LEFT JOIN accounts bot ON bot.id::text = opponent->>'id' AND bot.is_demo_bot
          LEFT JOIN match_seats s ON s.match_id = h.match_id AND s.account_id = bot.id
        )
        WHERE NOT (h.account_id = ANY($1::uuid[])) AND EXISTS (
          SELECT FROM jsonb_array_elements(h.opponents) AS entry(opponent) WHERE opponent->>'id' = ANY($1::text[])
        )
      `, [ids]);
      await tx.query("UPDATE match_seats SET account_id = NULL, guest_token_hash = NULL, bot_alias = true WHERE account_id = ANY($1::uuid[])", [ids]);
      // Other account-owned rows cascade. Any unexpected foreign key rolls back the migration.
      await tx.query("DELETE FROM accounts WHERE id = ANY($1::uuid[]) AND is_demo_bot", [ids]);
    }
    await tx.query("ALTER TABLE accounts ADD CONSTRAINT accounts_humans_only CHECK (NOT is_demo_bot)");
    return { accounts: ids.length, archives };
  });
}

module.exports = { retireBotAccounts };
