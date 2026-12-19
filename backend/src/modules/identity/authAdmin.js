/**
 * Supabase Auth admin calls for UC-02. They need the secret key, which stays on the server.
 * Passwords never pass through this API (NFR-02): the Employee sets one with a single-use link.
 */
function createAuthAdmin({ supabaseUrl, supabaseSecretKey }) {
  async function call(method, route, body) {
    if (!supabaseUrl || !supabaseSecretKey) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY to manage accounts.');
    const res = await fetch(`${supabaseUrl}/auth/v1/admin${route}`, {
      method,
      headers: { apikey: supabaseSecretKey, Authorization: `Bearer ${supabaseSecretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const error = new Error(`Supabase Auth ${method} ${route.split('/')[1]}: ${res.status} ${data?.msg || data?.message || ''}`);
      error.code = data?.error_code;
      throw error;
    }
    return data;
  }

  return {
    /** Creates the Auth user without a password. No email is sent; the Manager passes the link on. */
    async invite(email) {
      const data = await call('POST', '/generate_link', { type: 'invite', email });
      return { userId: data.id, token: data.hashed_token, type: 'invite' };
    },
    /** A new link for an Employee who lost the first one or forgot the password. */
    async recovery(email) {
      const data = await call('POST', '/generate_link', { type: 'recovery', email });
      return { token: data.hashed_token, type: 'recovery' };
    },
    remove: (userId) => call('DELETE', `/users/${userId}`),
  };
}

module.exports = { createAuthAdmin };
