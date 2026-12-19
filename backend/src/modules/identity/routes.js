const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { notFound } = require('../../errors');
const { isUuid } = require('../../ids');

/** Identity and Accounts (PA3 Figure 3.3): UC-01 profile after login and UC-02 account management. */
function identityRoutes(accounts) {
  const router = express.Router();
  const manager = requireRole('MANAGER');
  const send = (fn, status = 200) => (req, res, next) => fn(req).then((body) => res.status(status).json(body)).catch(next);

  // UC-01 step 7: after Supabase sign-in the client asks who the user is and which role they have.
  router.get('/me', (req, res) => {
    const { userId, teamId, email, role, fullName } = req.user;
    res.json({ userId, teamId, email, role, fullName });
  });

  router.param('userId', (_req, _res, next, value) => next(isUuid(value) ? undefined : notFound()));
  router.get('/accounts', manager, send((req) => accounts.list(req.user)));
  router.post('/accounts', manager, send((req) => accounts.create(req.user, req.body || {}), 201));
  router.put('/accounts/:userId', manager, send((req) => accounts.update(req.user, req.params.userId, req.body || {})));
  router.put('/accounts/:userId/status', manager, send((req) => accounts.setActive(req.user, req.params.userId, req.body || {})));
  router.post('/accounts/:userId/password-link', manager, send((req) => accounts.passwordLink(req.user, req.params.userId), 201));

  return router;
}

module.exports = identityRoutes;
