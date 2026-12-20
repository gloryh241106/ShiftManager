import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell from '../components/AppShell';
import OvertimeOffers from '../components/OvertimeOffers';
import { api } from '../lib/api';
import { DAYS, POSITION_LABEL, SHIFT_LABEL, factoryTime, formatDate, nextMonday } from '../lib/schedule';

// S-04 Weekly Scheduling (UC-05; FR-04 to FR-08). Manager only; the API enforces the role and team.

export default function SchedulingPage() {
  const [weekStart, setWeekStart] = useState(nextMonday());
  const [week, setWeek] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false); // a write is running: the week must not change
  const [message, setMessage] = useState(null); // { kind: 'error' | 'ok', text }
  const [slotErrors, setSlotErrors] = useState({});
  const [shortage, setShortage] = useState(null); // pending shortage confirmation (AC-11)

  // A response may arrive after the Manager has moved to another week; such a response is ignored.
  const selectedWeek = useRef(weekStart);
  selectedWeek.current = weekStart;

  const load = useCallback(async () => {
    const isCurrent = () => selectedWeek.current === weekStart;
    setBusy(true);
    setWeek((prev) => (prev?.weekStart === weekStart ? prev : null));
    setMessage(null);
    setSlotErrors({});
    setShortage(null);
    try {
      const result = await api(`/scheduling/weeks/${weekStart}`);
      if (isCurrent()) setWeek(result);
    } catch (err) {
      if (isCurrent()) {
        setWeek(null);
        setMessage({ kind: 'error', text: err.message });
      }
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [weekStart]);

  useEffect(() => {
    load();
  }, [load]);

  const names = useMemo(() => new Map((week?.employees || []).map((e) => [e.employeeId, e.fullName])), [week]);
  const assignedBySlot = useMemo(
    () => new Map((week?.assignments || []).map((a) => [a.slotId, a.employeeId])),
    [week],
  );
  const uncovered = useMemo(() => new Set(week?.metrics.uncoveredSlotIds || []), [week]);
  const editable = week?.showing === 'DRAFT';

  async function generate() {
    setBusy(true);
    setSaving(true);
    setMessage(null);
    setSlotErrors({});
    try {
      const result = await api(`/scheduling/weeks/${weekStart}/draft`, { method: 'POST' });
      setWeek(result);
      setMessage({ kind: 'ok', text: 'Draft generated and saved. It is not published yet.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  async function changeSlot(slotId, employeeId) {
    setBusy(true);
    setSaving(true);
    setMessage(null);
    setSlotErrors((prev) => ({ ...prev, [slotId]: undefined }));
    try {
      const result = await api(`/scheduling/weeks/${weekStart}/draft/slots/${slotId}`, {
        method: 'PUT',
        body: JSON.stringify({ employeeId: employeeId || null, draftRevision: week.draft.revision }),
      });
      setWeek(result);
    } catch (err) {
      // AC-10: show the violated constraint next to the position; the previous draft stays.
      setSlotErrors((prev) => ({ ...prev, [slotId]: err.message }));
      if (err.code === 'STALE_DRAFT') await load();
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  async function publish(shortageConfirmed) {
    setBusy(true);
    setSaving(true);
    setMessage(null);
    try {
      const result = await api(`/scheduling/weeks/${weekStart}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          draftId: week.draft.draftId,
          draftRevision: week.draft.revision,
          draftContentHash: week.draft.contentHash,
          shortageConfirmed,
        }),
      });
      setShortage(null);
      setWeek(await api(`/scheduling/weeks/${weekStart}`));
      setMessage({
        kind: 'ok',
        text: `Published version ${result.versionNumber}. ${result.pendingAcknowledgements} employee(s) must acknowledge the changes.`,
      });
    } catch (err) {
      if (err.code === 'SHORTAGE_CONFIRMATION_REQUIRED') {
        setShortage(err.message);
      } else {
        setShortage(null);
        setMessage({ kind: 'error', text: err.message });
      }
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  const days = useMemo(() => {
    const groups = new Map();
    for (const slot of week?.slots || []) {
      if (!groups.has(slot.dayOfWeek)) groups.set(slot.dayOfWeek, []);
      groups.get(slot.dayOfWeek).push(slot);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [week]);

  return (
    <AppShell mainClassName="scheduling">
      <h1>S-04 Weekly Scheduling</h1>

      <div className="toolbar">
        <label htmlFor="week">Week starting (Monday)</label>
        <input id="week" type="date" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} disabled={saving} />
        <button type="button" onClick={generate} disabled={busy || !week}>
          {week?.currentVersion ? 'Create revision' : week?.draft ? 'Regenerate draft' : 'Generate draft'}
        </button>
        <button type="button" onClick={() => publish(false)} disabled={busy || !editable}>
          Publish schedule
        </button>
      </div>

      <p aria-live="polite" className={message?.kind === 'error' ? 'form-message' : 'status-message'}>
        {busy ? 'Working…' : message?.text}
      </p>

      {shortage && (
        <div role="alertdialog" aria-labelledby="shortage-title" className="confirm">
          <p id="shortage-title">
            <strong>{shortage}</strong> Uncovered positions stay marked as Uncovered after publication.
          </p>
          <ul>
            {week.slots.filter((slot) => uncovered.has(slot.slotId)).map((slot) => (
              <li key={slot.slotId}>
                {DAYS[slot.dayOfWeek]} {slot.isOvertime ? 'Overtime' : SHIFT_LABEL[slot.shiftType] || slot.shiftType}{' '}
                {POSITION_LABEL[slot.position] || slot.position} {slot.slotIndex + 1}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => publish(true)} disabled={busy}>
            Publish anyway
          </button>
          <button type="button" className="secondary" onClick={() => setShortage(null)} disabled={busy}>
            Go back
          </button>
        </div>
      )}

      {week && (
        <>
          <section aria-label="Schedule status" className="summary">
            <p>
              Week of {formatDate(week.weekStart)} · Status: <strong>{week.cycleStatus.replace(/_/g, ' ')}</strong>
              {week.currentVersion && <> · Official version {week.currentVersion.versionNumber}</>}
              {week.draft && <> · Draft revision {week.draft.revision} (not published)</>}
            </p>
            <p>
              Coverage: {week.metrics.assignedPositions} of {week.metrics.requiredPositions} positions ·{' '}
              <strong>{week.metrics.uncoveredSlotIds.length} uncovered</strong> ({week.metrics.uncoveredWorkerHours}{' '}
              uncovered worker-hours)
            </p>
            <p>
              Fairness history: {week.metrics.historyWeeksUsed} of 4 preceding weeks used
              {week.metrics.missingHistoryWeeks > 0 &&
                ` (${week.metrics.missingHistoryWeeks} missing week(s) are not counted as zero hours)`}
            </p>
          </section>

          {week.showing === 'NONE' && <p>No draft or official schedule yet. Generate a draft to start.</p>}

          <OvertimeOffers
            weekStart={week.weekStart}
            refresh={`${week.draft?.revision}-${week.currentVersion?.versionNumber}`}
          />

          {week.showing !== 'NONE' && (
            <div className="grid-scroll">
            <table className="grid">
              <caption>{editable ? 'Draft assignments (editable)' : 'Official assignments (read only)'}</caption>
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col">Shift</th>
                  <th scope="col">Position</th>
                  <th scope="col">Assigned employee</th>
                </tr>
              </thead>
              <tbody>
                {days.map(([day, slots]) =>
                  slots.map((slot, i) => {
                    const assigned = assignedBySlot.get(slot.slotId) || '';
                    const qualified = week.employees.filter((e) => e.qualifications.includes(slot.position));
                    const shift = slot.isOvertime
                      ? `Overtime ${factoryTime(slot.start)}–${factoryTime(slot.end)}`
                      : SHIFT_LABEL[slot.shiftType] || slot.shiftType;
                    const label = `${DAYS[day]} ${shift} ${
                      POSITION_LABEL[slot.position] || slot.position
                    } ${slot.slotIndex + 1}`;
                    return (
                      <tr key={slot.slotId} className={uncovered.has(slot.slotId) ? 'uncovered' : undefined}>
                        {i === 0 && (
                          <th scope="rowgroup" rowSpan={slots.length}>
                            {DAYS[day]}
                            <br />
                            {formatDate(slot.shiftDate)}
                          </th>
                        )}
                        <td>{shift}</td>
                        <td>{POSITION_LABEL[slot.position] || slot.position}</td>
                        <td>
                          {editable && !slot.started ? (
                            <select
                              aria-label={`Employee for ${label}`}
                              value={assigned}
                              disabled={busy}
                              onChange={(e) => changeSlot(slot.slotId, e.target.value)}
                            >
                              <option value="">Uncovered (no one assigned)</option>
                              {qualified.map((e) => (
                                <option key={e.employeeId} value={e.employeeId}>
                                  {e.fullName}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span>{assigned ? names.get(assigned) || 'Former employee' : 'Uncovered'}</span>
                          )}
                          {uncovered.has(slot.slotId) && editable && <span className="tag">Uncovered</span>}
                          {slotErrors[slot.slotId] && (
                            <p className="field-error" role="alert">
                              {slotErrors[slot.slotId]}
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
            </div>
          )}

          {week.showing !== 'NONE' && (
            <div className="grid-scroll">
            <table className="grid">
              <caption>Workload and fairness (target week plus history)</caption>
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  <th scope="col">Hours this week</th>
                  <th scope="col">Deviation from target (window)</th>
                  <th scope="col">Night shifts (window)</th>
                  <th scope="col">Prefer Not conflicts</th>
                </tr>
              </thead>
              <tbody>
                {week.metrics.employees.map((e) => (
                  <tr key={e.employeeId}>
                    <th scope="row">{e.fullName}</th>
                    <td>{e.weekHours}</td>
                    <td>{e.deviation > 0 ? `+${e.deviation}` : e.deviation} h</td>
                    <td>{e.nights}</td>
                    <td>{e.preferNotConflicts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
