const { jwtVerify, createRemoteJWKSet } = require('jose');

/**
 * Builds the function that verifies a Supabase Auth access token.
 * With SUPABASE_JWT_SECRET set it checks the legacy HS256 signature;
 * otherwise it uses the project's public signing keys (JWKS).
 */
function createTokenVerifier({ supabaseUrl, supabaseJwtSecret }) {
  const audience = 'authenticated';

  if (supabaseJwtSecret) {
    const key = new TextEncoder().encode(supabaseJwtSecret);
    return async (token) => (await jwtVerify(token, key, { audience })).payload;
  }

  if (!supabaseUrl) {
    return async () => {
      throw new Error('Token verification is not configured: set SUPABASE_URL or SUPABASE_JWT_SECRET.');
    };
  }

  const jwks = createRemoteJWKSet(new URL('/auth/v1/.well-known/jwks.json', supabaseUrl));
  return async (token) =>
    (await jwtVerify(token, jwks, { audience, issuer: new URL('/auth/v1', supabaseUrl).href })).payload;
}

module.exports = { createTokenVerifier };
