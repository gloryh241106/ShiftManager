const request = require('supertest');
const { createApp } = require('../src/app');

const accounts = {
  'u-emp': { userId: 'u-emp', teamId: 't-a', email: 'emp.a01@example.test', role: 'EMPLOYEE', isActive: true, fullName: 'Employee A01' },
  'u-off': { userId: 'u-off', teamId: 't-a', email: 'off@example.test', role: 'EMPLOYEE', isActive: false, fullName: 'Disabled' },
  'u-norole': { userId: 'u-norole', teamId: 't-a', email: 'norole@example.test', role: null, isActive: true, fullName: 'No role' },
};

// Test double for Supabase token verification: "valid:<userId>" is accepted.
async function verifyToken(token) {
  if (!token.startsWith('valid:')) throw new Error('bad signature');
  return { sub: token.slice('valid:'.length) };
}

const app = createApp({
  verifyToken,
  accounts: { findById: async (id) => accounts[id] || null },
});

describe('GET /api/health', () => {
  it('returns ok without a token', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('GET /api/me (UC-01, FR-03, NFR-04)', () => {
  it('rejects a request without a token with 401', async () => {
    const res = await request(app).get('/api/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects an invalid or expired token with 401', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer forged');
    expect(res.status).toBe(401);
  });

  it('rejects a disabled account with 403 (UC-01 E3)', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer valid:u-off');
    expect(res.status).toBe(403);
  });

  it('rejects an account with no role with 403 (UC-01 E3)', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer valid:u-norole');
    expect(res.status).toBe(403);
  });

  it('rejects a token for an unknown account with 403', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer valid:u-missing');
    expect(res.status).toBe(403);
  });

  it('returns the profile and role of an active account', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer valid:u-emp');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: 'u-emp',
      teamId: 't-a',
      email: 'emp.a01@example.test',
      role: 'EMPLOYEE',
      fullName: 'Employee A01',
    });
  });
});

describe('unknown API routes', () => {
  it('return 404 for an authenticated user', async () => {
    const res = await request(app).get('/api/nothing-here').set('Authorization', 'Bearer valid:u-emp');
    expect(res.status).toBe(404);
  });
});
