const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { badRequest } = require('../../errors');
const { isMonday } = require('./week');

/**
 * Scheduling routes (UC-05, S-04). Only Managers schedule, and only for their own team (BR-01, NFR-04):
 * the team always comes from the verified account, never from the request.
 */
function schedulingRoutes(service) {
  const router = express.Router();
  router.use('/scheduling', requireRole('MANAGER'));

  router.param('weekStart', (_req, _res, next, value) => {
    next(isMonday(value) ? undefined : badRequest('The week must start on a Monday (YYYY-MM-DD).'));
  });

  const handle = (fn) => (req, res, next) => fn(req, res).catch(next);

  router.get(
    '/scheduling/weeks/:weekStart',
    handle(async (req, res) => res.json(await service.getWeek(req.user.teamId, req.params.weekStart))),
  );

  router.post(
    '/scheduling/weeks/:weekStart/draft',
    handle(async (req, res) => res.status(201).json(await service.generate(req.user.teamId, req.params.weekStart))),
  );

  router.put(
    '/scheduling/weeks/:weekStart/draft/slots/:slotId',
    handle(async (req, res) => {
      const { employeeId = null, draftRevision } = req.body || {};
      if (!Number.isInteger(draftRevision)) throw badRequest('draftRevision is required.');
      if (employeeId !== null && typeof employeeId !== 'string') throw badRequest('employeeId must be a string or null.');
      res.json(
        await service.changeAssignment(req.user.teamId, req.params.weekStart, {
          slotId: req.params.slotId,
          employeeId,
          draftRevision,
        }),
      );
    }),
  );

  router.post(
    '/scheduling/weeks/:weekStart/publish',
    handle(async (req, res) => {
      const { draftId, draftRevision, draftContentHash, shortageConfirmed = false } = req.body || {};
      if (typeof draftId !== 'string' || !Number.isInteger(draftRevision) || typeof draftContentHash !== 'string') {
        throw badRequest('draftId, draftRevision and draftContentHash of the reviewed draft are required.');
      }
      res.status(201).json(
        await service.publish(req.user.teamId, req.params.weekStart, req.user.userId, {
          draftId,
          draftRevision,
          draftContentHash,
          shortageConfirmed: shortageConfirmed === true,
        }),
      );
    }),
  );

  return router;
}

module.exports = schedulingRoutes;
