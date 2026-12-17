const { requireRole } = require('../src/middleware/authenticate');

function run(middleware, user) {
  let passed;
  middleware({ user }, {}, (err) => {
    passed = err;
  });
  return passed;
}

describe('requireRole (FR-02)', () => {
  it('lets a listed role through', () => {
    expect(run(requireRole('MANAGER'), { role: 'MANAGER' })).toBeUndefined();
  });

  it('blocks a role that is not listed with 403', () => {
    const err = run(requireRole('MANAGER'), { role: 'EMPLOYEE' });
    expect(err.status).toBe(403);
  });

  it('blocks a request with no user', () => {
    const err = run(requireRole('BOSS'), undefined);
    expect(err.status).toBe(403);
  });
});
