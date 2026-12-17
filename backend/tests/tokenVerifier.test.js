const { SignJWT } = require('jose');
const { createTokenVerifier } = require('../src/modules/identity/tokenVerifier');

const secret = 'test-secret-at-least-32-characters-long';
const key = new TextEncoder().encode(secret);

function sign({ audience = 'authenticated', expiresIn = '1h', signingKey = key } = {}) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-1')
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(signingKey);
}

describe('createTokenVerifier with the HS256 secret (FR-03, NFR-04)', () => {
  const verify = createTokenVerifier({ supabaseUrl: '', supabaseJwtSecret: secret });

  it('accepts a valid token and returns its subject', async () => {
    const claims = await verify(await sign());
    expect(claims.sub).toBe('user-1');
  });

  it('rejects a token signed with another key', async () => {
    const other = new TextEncoder().encode('another-secret-at-least-32-characters');
    await expect(verify(await sign({ signingKey: other }))).rejects.toThrow();
  });

  it('rejects an expired token (TC-10)', async () => {
    const expired = await sign({ expiresIn: Math.floor(Date.now() / 1000) - 60 });
    await expect(verify(expired)).rejects.toThrow();
  });

  it('rejects a token for another audience', async () => {
    await expect(verify(await sign({ audience: 'anon' }))).rejects.toThrow();
  });
});

describe('createTokenVerifier without configuration', () => {
  it('rejects every token', async () => {
    const verify = createTokenVerifier({ supabaseUrl: '', supabaseJwtSecret: '' });
    await expect(verify('anything')).rejects.toThrow(/not configured/);
  });
});
