const postgres = require('postgres');
const config = require('./config');

let client;

/**
 * Returns the shared Postgres.js client. It is created on first use so that
 * tests and the health check run without a database.
 * Prepared statements are off because Vercel uses the Supabase transaction
 * pooler (PA3 Section 3.5). Idle connections close so that they do not fill the pooler.
 */
function getSql() {
  if (!client) {
    if (!config.databaseUrl) {
      throw new Error('DATABASE_URL is not set. Copy backend/.env.example to backend/.env.');
    }
    client = postgres(config.databaseUrl, { prepare: false, ssl: 'require', max: 5, idle_timeout: 20 });
  }
  return client;
}

/**
 * Runs `work` in one READ COMMITTED transaction that holds the team row lock
 * (PA3 ADR-002). Publishes (UC-05) and replacement confirmations (UC-09) of
 * one team therefore run one at a time; any error rolls the whole write back.
 */
async function withTeamLock(sql, teamId, work) {
  return sql.begin('isolation level read committed', async (tx) => {
    const locked = await tx`select team_id from teams where team_id = ${teamId} for update`;
    if (locked.length === 0) {
      throw new Error(`Team ${teamId} does not exist.`);
    }
    return work(tx);
  });
}

module.exports = { getSql, withTeamLock };
