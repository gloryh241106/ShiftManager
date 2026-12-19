const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { badRequest, notFound } = require('../../errors');
const { isUuid } = require('../../ids');
const { createAvailabilityService } = require('./availability');
const { createOvertimeService } = require('./overtime');
const { createStaffingService } = require('./staffing');
const { isMonday } = require('./week');

/**
 * Scheduling inputs: availability (UC-03, S-10), staffing (UC-04, S-11) and overtime (FR-22).
 * Team and Employee always come from the verified account, never from the request (NFR-04).
 */
function inputRoutes(deps) {
  const availability = createAvailabilityService(deps);
  const staffing = createStaffingService(deps);
  const overtime = createOvertimeService(deps);
  const router = express.Router();
  const employee = requireRole('EMPLOYEE');
  const manager = requireRole('MANAGER');

  router.param('weekStart', (_req, _res, next, value) => {
    next(isMonday(value) ? undefined : badRequest('The week must start on a Monday (YYYY-MM-DD).'));
  });
  for (const name of ['offerId', 'signupId']) {
    router.param(name, (_req, _res, next, value) => next(isUuid(value) ? undefined : notFound()));
  }
  const send = (fn, status = 200) => (req, res, next) => fn(req).then((body) => res.status(status).json(body)).catch(next);

  router.get('/availability', employee, send((req) => availability.get(req.user)));
  router.get('/availability/:weekStart', employee, send((req) => availability.get(req.user, req.params.weekStart)));
  router.put('/availability/:weekStart', employee, send((req) => availability.save(req.user, req.params.weekStart, req.body || {})));
  router.delete('/availability/:weekStart', employee, send((req) => availability.reset(req.user, req.params.weekStart)));

  router.get('/staffing/:weekStart', manager, send((req) => staffing.get(req.user, req.params.weekStart)));
  router.put('/staffing/:weekStart', manager, send((req) => staffing.saveWeek(req.user, req.params.weekStart, req.body?.cells)));
  router.put(
    '/staffing/:weekStart/template',
    manager,
    send((req) => staffing.saveTemplate(req.user, req.params.weekStart, req.body?.cells)),
  );

  router.get('/overtime/:weekStart', requireRole('EMPLOYEE', 'MANAGER'), send((req) => overtime.list(req.user, req.params.weekStart)));
  router.post('/overtime/offers', manager, send((req) => overtime.post(req.user, req.body), 201));
  router.put('/overtime/offers/:offerId', manager, send((req) => overtime.changeTerms(req.user, req.params.offerId, req.body)));
  router.delete('/overtime/offers/:offerId', manager, send((req) => overtime.cancel(req.user, req.params.offerId)));
  router.put(
    '/overtime/offers/:offerId/signups/:signupId',
    manager,
    send((req) => overtime.decide(req.user, req.params.offerId, req.params.signupId, req.body?.decision)),
  );
  router.put('/overtime/offers/:offerId/signup', employee, send((req) => overtime.signUp(req.user, req.params.offerId, req.body || {})));
  router.delete('/overtime/offers/:offerId/signup', employee, send((req) => overtime.withdraw(req.user, req.params.offerId)));

  return router;
}

module.exports = inputRoutes;
