const { unauthorized, forbidden } = require('../errors');

const ROLES = ['EMPLOYEE', 'MANAGER', 'BOSS'];

function bearerToken(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token ? token : null;
}

/**
 * Express middleware for the Identity and Accounts component (PA3 Figure 3.3).
 * 1. Verifies the Supabase access token (FR-03, NFR-04): missing or invalid -> 401.
 * 2. Loads the application account: unknown, inactive or without a role -> 403 (UC-01 E3).
 * The resolved account is stored on req.user for role, team and object checks.
 *
 * @param {object} deps
 * @param {(token: string) => Promise<{ sub: string }>} deps.verifyToken
 * @param {(userId: string) => Promise<object|null>} deps.findAccount
 */
function createAuthenticate({ verifyToken, findAccount }) {
  return async function authenticate(req, _res, next) {
    try {
      const token = bearerToken(req);
      if (!token) throw unauthorized();

      let claims;
      try {
        claims = await verifyToken(token);
      } catch {
        throw unauthorized('The session is invalid or has expired. Please log in again.');
      }

      const account = await findAccount(claims.sub);
      if (!account || !account.isActive || !ROLES.includes(account.role)) {
        throw forbidden('This account is disabled or has no role assigned.');
      }

      req.user = account;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Allows the request only for the listed roles (FR-02). */
function requireRole(...roles) {
  return function checkRole(req, _res, next) {
    if (!req.user || !roles.includes(req.user.role)) {
      next(forbidden());
      return;
    }
    next();
  };
}

module.exports = { createAuthenticate, requireRole, ROLES };
