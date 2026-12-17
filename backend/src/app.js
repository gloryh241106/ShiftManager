const express = require('express');
const cors = require('cors');
const config = require('./config');
const { getSql } = require('./db');
const { createAuthenticate } = require('./middleware/authenticate');
const errorHandler = require('./middleware/errorHandler');
const { notFound } = require('./errors');
const { createTokenVerifier } = require('./modules/identity/tokenVerifier');
const { createAccountRepository } = require('./modules/identity/accountRepository');
const identityRoutes = require('./modules/identity/routes');

/**
 * Builds the Express app. Dependencies can be replaced in tests.
 * Module layout follows PA3 Figure 3.3: identity, scheduling, roster, coverage.
 */
function createApp(deps = {}) {
  const verifyToken = deps.verifyToken || createTokenVerifier(config);
  const accounts = deps.accounts || createAccountRepository(getSql);

  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: config.corsOrigins.length ? config.corsOrigins : false }));
  app.use(express.json({ limit: '100kb' }));

  // Smoke test checklist (PA4 Section 2.6): the API health check returns OK.
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  // Every route below needs a valid token and an active account with a role (FR-02, FR-03, NFR-04).
  const authenticate = createAuthenticate({ verifyToken, findAccount: (id) => accounts.findById(id) });
  app.use('/api', authenticate);
  app.use('/api', identityRoutes());

  app.use('/api', (_req, _res, next) => next(notFound()));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
