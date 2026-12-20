/**
 * SchedulingService (PA3 Section 4.3): UC-05 generate, adjust and publish a weekly schedule.
 * Hard constraints come from the engine; publication follows ADR-002 (one team-locked transaction).
 */
const { withTeamLock } = require('../../db');
const { HttpError, conflict } = require('../../errors');
const engine = require('./engine');
const repo = require('./repository');

const GENERATION_BUDGET_MS = 25 * 1000; // ADR-003: stop by 25 s to answer within NFR-01's 30 s

const reasonsText = (codes) => codes.map((c) => engine.REASONS[c] || c);

function hashOf(assignments) {
  return repo.sha256(engine.contentKey(assignments));
}

function createSchedulingService({ getSql, now, budgetMs = GENERATION_BUDGET_MS }) {
  /** S-04 state for one week: slots, the saved draft or the current version, and the indicators. */
  async function getWeek(teamId, weekStart) {
    const sql = getSql();
    const { snapshot, version, versionAssignments } = await repo.loadSnapshot(sql, teamId, weekStart, now());
    const draft = await repo.findDraft(sql, teamId, weekStart);
    const shown = draft ? draft.assignments : versionAssignments.map(({ slotId, employeeId }) => ({ slotId, employeeId }));
    return {
      weekStart,
      cycleStatus: await repo.cycleStatus(sql, teamId, weekStart),
      currentVersion: version
        ? { versionId: version.version_id, versionNumber: version.version_number, publishedAt: version.published_at }
        : null,
      draft: draft
        ? {
            draftId: draft.draft_id,
            revision: draft.draft_revision,
            contentHash: draft.draft_content_hash,
            generatedAt: draft.generated_at,
            baseVersionId: draft.base_version_id,
          }
        : null,
      showing: draft ? 'DRAFT' : version ? 'OFFICIAL' : 'NONE',
      slots: snapshot.slots.map((s) => ({
        ...s,
        start: new Date(s.start).toISOString(),
        end: new Date(s.end).toISOString(),
        started: s.start <= now(),
      })),
      employees: snapshot.employees.map((e) => ({
        employeeId: e.employeeId,
        fullName: e.fullName,
        qualifications: e.qualifications,
        availability: e.availability,
      })),
      assignments: shown,
      metrics: engine.computeMetrics(snapshot, shown),
    };
  }

  /** UC-05 steps 4-8: generate (or regenerate) the draft from a fresh snapshot. */
  async function generate(teamId, weekStart) {
    const sql = getSql();
    const startedAt = now();
    await repo.markDrafting(sql, teamId, weekStart, startedAt);
    const { snapshot, snapshotHash, version } = await repo.loadSnapshot(sql, teamId, weekStart, startedAt);
    if (snapshot.slots.length === 0) {
      throw new HttpError(422, 'NO_STAFFING_REQUIREMENTS', 'No staffing requirements apply to this week (UC-05 pre-condition).');
    }
    const result = engine.generateDraft(snapshot, { deadlineMs: Date.now() + budgetMs });
    if (result.timedOut) {
      // UC-05 E3: positions that were not tried must not look like a real shortage.
      throw new HttpError(
        503,
        'GENERATION_TIMEOUT',
        'The draft could not be completed within the time limit. The saved draft and the official schedule are unchanged.',
      );
    }
    const violations = engine.validateDraft(snapshot, result.assignments);
    if (violations.length > 0) {
      // Never expected; a draft that fails validation is not saved (NFR-01: keep existing data).
      throw new Error(`Generated draft failed validation: ${JSON.stringify(violations)}`);
    }
    await withTeamLock(sql, teamId, async (tx) => {
      const previous = await repo.findDraft(tx, teamId, weekStart);
      await repo.saveDraft(tx, {
        teamId,
        weekStart,
        baseVersionId: version ? version.version_id : null,
        revision: previous ? previous.draft_revision + 1 : 1,
        contentHash: hashOf(result.assignments),
        snapshotHash,
        shortageCount: result.metrics.uncoveredSlotIds.length,
        slots: snapshot.slots,
        assignments: result.assignments,
      });
    });
    return getWeek(teamId, weekStart);
  }

  /** UC-05 A1: assign an employee to a slot or leave it unfilled, revalidating hard constraints (FR-06). */
  async function changeAssignment(teamId, weekStart, { slotId, employeeId, draftRevision }) {
    const sql = getSql();
    await withTeamLock(sql, teamId, async (tx) => {
      const draft = await repo.findDraft(tx, teamId, weekStart);
      if (!draft) throw conflict('NO_DRAFT', 'There is no draft for this week. Generate one first.');
      if (draft.draft_revision !== draftRevision) {
        throw conflict('STALE_DRAFT', 'The draft changed since you opened it. Reload the page and try again.');
      }
      const { snapshot, snapshotHash } = await repo.loadSnapshot(tx, teamId, weekStart, now());
      const slot = snapshot.slots.find((s) => s.slotId === slotId);
      if (!slot) throw new HttpError(404, 'NOT_FOUND', 'This position is not part of the week.');
      if (slot.start <= now()) {
        throw new HttpError(422, 'SHIFT_STARTED', 'This shift has already started and cannot be changed in the draft.');
      }
      const assignments = draft.assignments.filter((a) => a.slotId !== slotId);
      if (employeeId) {
        assignments.push({ slotId, employeeId });
        const index = engine.indexSnapshot(snapshot);
        const reasons = engine.checkEligibility(snapshot, index, assignments, slotId, employeeId);
        if (reasons.length > 0) {
          // AC-10: reject, state the violated constraint and keep the previous draft.
          throw new HttpError(422, 'CONSTRAINT_VIOLATION', reasonsText(reasons).join(' '), { reasons });
        }
      }
      const metrics = engine.computeMetrics(snapshot, assignments);
      await repo.saveDraft(tx, {
        teamId,
        weekStart,
        baseVersionId: draft.base_version_id,
        revision: draft.draft_revision + 1,
        contentHash: hashOf(assignments),
        snapshotHash,
        shortageCount: metrics.uncoveredSlotIds.length,
        slots: snapshot.slots,
        assignments,
      });
    });
    return getWeek(teamId, weekStart);
  }

  /** UC-05 steps 10-12: revalidate, confirm shortages and publish a new immutable version (ADR-002). */
  async function publish(teamId, weekStart, managerId, { draftId, draftRevision, draftContentHash, shortageConfirmed }) {
    const sql = getSql();
    const published = await withTeamLock(sql, teamId, async (tx) => {
      const draft = await repo.findDraft(tx, teamId, weekStart);
      if (
        !draft ||
        draft.draft_id !== draftId ||
        draft.draft_revision !== draftRevision ||
        draft.draft_content_hash !== draftContentHash
      ) {
        throw conflict('STALE_DRAFT', 'The draft you reviewed is no longer the saved draft. Reload and review it again.');
      }
      const nowMs = now();
      const { snapshot, version, versionAssignments } = await repo.loadSnapshot(tx, teamId, weekStart, nowMs);
      if ((version ? version.version_id : null) !== draft.base_version_id) {
        throw conflict('STALE_DRAFT', 'A newer official version was published. Regenerate or review the draft again.');
      }

      const violations = engine.validateDraft(snapshot, draft.assignments);
      // Shifts that have started must keep their official assignment (UC-05 A3).
      for (const slot of snapshot.slots.filter((s) => s.start <= nowMs)) {
        const official = snapshot.frozen.find((a) => a.slotId === slot.slotId);
        const drafted = draft.assignments.find((a) => a.slotId === slot.slotId);
        if ((official && official.employeeId) !== (drafted && drafted.employeeId)) {
          violations.push({ slotId: slot.slotId, employeeId: drafted && drafted.employeeId, reasons: ['SHIFT_STARTED'] });
        }
      }
      if (violations.length > 0) {
        throw conflict(
          'DRAFT_INVALID',
          'The draft no longer satisfies the current inputs. Review or regenerate it.',
          violations.map((v) => ({ ...v, messages: reasonsText(v.reasons) })),
        );
      }

      const metrics = engine.computeMetrics(snapshot, draft.assignments);
      const shortage = metrics.uncoveredSlotIds.length;
      if (shortage > 0 && shortageConfirmed !== true) {
        // FR-07, BR-05, AC-11: publishing with uncovered positions needs explicit confirmation.
        throw conflict('SHORTAGE_CONFIRMATION_REQUIRED', `Publish with ${shortage} uncovered position(s)?`, {
          uncoveredPositions: shortage,
          uncoveredWorkerHours: metrics.uncoveredWorkerHours,
        });
      }
      const result = await repo.publishVersion(tx, {
        teamId,
        weekStart,
        managerId,
        rows: repo.versionRowsFor(snapshot.slots, draft.assignments, versionAssignments, nowMs),
        previous: version,
        previousAssignments: versionAssignments,
      });
      await repo.deleteDraft(tx, teamId, weekStart);
      return result;
    });
    return {
      versionId: published.version_id,
      versionNumber: published.version_number,
      publishedAt: published.published_at,
      pendingAcknowledgements: published.pendingAcknowledgements,
    };
  }

  return { getWeek, generate, changeAssignment, publish };
}

module.exports = { createSchedulingService };
