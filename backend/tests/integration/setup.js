const path = require('path');
const postgres = require('postgres');

const env = require('dotenv').config({ path: path.join(__dirname, '../../.env.test') }).parsed || {};

/**
 * Opens one transaction on the Supabase test project (backend/.env.test, seeded with FX-BASE).
 * `close` always rolls it back, so a run leaves no data behind.
 */
async function openTestTransaction() {
  if (!env.DATABASE_URL) throw new Error('backend/.env.test with DATABASE_URL is required.');
  const sql = postgres(env.DATABASE_URL, { prepare: false, ssl: 'require', max: 1 });
  let finished;
  let rollback;
  const tx = await new Promise((ready, fail) => {
    finished = sql
      .begin((t) => {
        // The API opens its own transactions; inside this one they become savepoints.
        ready(new Proxy(t, { get: (target, key) => (key === 'begin' ? (_mode, work) => t.savepoint(work) : target[key]) }));
        return new Promise((_resolve, reject) => {
          rollback = () => reject(new Error('ROLLBACK'));
        });
      })
      .catch((error) => {
        if (error.message !== 'ROLLBACK') fail(error);
      });
  });
  return {
    tx,
    async close() {
      rollback();
      await finished;
      await sql.end();
    },
  };
}

module.exports = { openTestTransaction };
