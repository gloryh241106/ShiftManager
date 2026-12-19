import { useEffect, useState } from 'react';
import AppShell from '../components/AppShell';
import OvertimeOffers from '../components/OvertimeOffers';
import { api } from '../lib/api';
import { DAY_NUMBERS, DAYS, POSITIONS, SHIFTS, addDays, formatDate, nextMonday } from '../lib/schedule';

// S-11 Staffing Configuration and Overtime Posting (UC-04; FR-21, FR-22). Manager only.

const keyOf = (c) => `${c.dayOfWeek}-${c.shiftType}-${c.position}`;
const toGrid = (cells) => Object.fromEntries(cells.map((c) => [keyOf(c), String(c.headcount)]));
const EMPTY_OFFER = { date: '', startTime: '14:00', endTime: '18:00', position: 'MACHINE_OPERATOR', headcount: '1', location: '', duties: '', note: '' };

function OfferForm({ onPosted }) {
  const [form, setForm] = useState(EMPTY_OFFER);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage(null);
    try {
      const result = await api('/overtime/offers', {
        method: 'POST',
        body: JSON.stringify({ ...form, headcount: form.headcount === '' ? null : Number(form.headcount) }),
      });
      setForm(EMPTY_OFFER);
      setMessage({ kind: 'ok', text: `Overtime offer posted for the week of ${formatDate(result.weekStart)}.` });
      onPosted(result.weekStart);
    } catch (err) {
      setErrors(err.details?.fields || {});
      setMessage({ kind: 'error', text: err.details?.fields ? 'Correct the marked fields.' : err.message });
    } finally {
      setBusy(false);
    }
  }

  const field = (name, label, type, extra = {}) => (
    <div className="fld">
      <label htmlFor={`offer-${name}`}>{label}</label>
      <input
        id={`offer-${name}`}
        type={type}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
        aria-invalid={Boolean(errors[name])}
        aria-describedby={errors[name] ? `offer-${name}-error` : undefined}
        {...extra}
      />
      {errors[name] && <p id={`offer-${name}-error`} className="field-error">{errors[name]}</p>}
    </div>
  );

  return (
    <section className="card">
      <h2>Post an overtime offer</h2>
      <p className="muted sm">At most 4 hours a shift. Employees decide whether to sign up; you then approve or reject.</p>
      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          {field('date', 'Shift date', 'date')}
          {field('startTime', 'Start time', 'time')}
          {field('endTime', 'End time', 'time')}
          <div className="fld">
            <label htmlFor="offer-position">Position</label>
            <select id="offer-position" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })}>
              {POSITIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
          {field('headcount', 'Employees needed', 'number', { min: 1, max: 50 })}
          {field('location', 'Location', 'text')}
        </div>
        {field('duties', 'Duties', 'text')}
        {field('note', 'Informational compensation note (optional)', 'text')}
        <button type="submit" disabled={busy}>Post offer</button>
        <p role="status" className={message?.kind === 'error' ? 'form-message' : 'status-message'}>{message?.text}</p>
      </form>
    </section>
  );
}

export default function StaffingPage() {
  const [weekStart, setWeekStart] = useState(nextMonday());
  const [target, setTarget] = useState('WEEK'); // WEEK or TEMPLATE
  const [data, setData] = useState(null);
  const [grid, setGrid] = useState(null);
  const [invalid, setInvalid] = useState(new Set());
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState(0);

  useEffect(() => {
    let ignore = false;
    setData(null);
    setMessage(null);
    if (!weekStart) return undefined;
    api(`/staffing/${weekStart}`)
      .then((result) => { if (!ignore) setData(result); })
      .catch((e) => { if (!ignore) setMessage({ kind: 'error', text: e.message }); });
    return () => { ignore = true; };
  }, [weekStart]);

  useEffect(() => {
    setGrid(data && toGrid(target === 'WEEK' ? data.week : data.template));
    setInvalid(new Set());
  }, [data, target]);

  const editable = target === 'TEMPLATE' || data?.editable;

  function fill(cells, text) {
    setGrid(toGrid(cells));
    setInvalid(new Set());
    setMessage({ kind: 'ok', text: `${text} Save to apply it.` });
  }

  async function save() {
    const cells = [];
    for (const dayOfWeek of DAY_NUMBERS) {
      for (const [shiftType] of SHIFTS) {
        for (const [position] of POSITIONS) {
          const cell = { dayOfWeek, shiftType, position };
          const text = grid[keyOf(cell)].trim();
          cells.push({ ...cell, headcount: text === '' ? null : Number(text) });
        }
      }
    }
    setBusy(true);
    setInvalid(new Set());
    setMessage(null);
    try {
      const result = await api(`/staffing/${weekStart}${target === 'TEMPLATE' ? '/template' : ''}`, {
        method: 'PUT',
        body: JSON.stringify({ cells }),
      });
      setData(result);
      setMessage({ kind: 'ok', text: 'Staffing configuration saved. It is used the next time a draft is generated.' });
    } catch (err) {
      setInvalid(new Set((err.details?.invalidCells || []).map(keyOf))); // the entries stay in the form (UC-04 E3)
      setMessage({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <h1>S-11 Staffing Configuration and Overtime Posting</h1>

      <section className="card">
        <h2>Required headcount</h2>
        <div className="form-grid">
          <div className="fld">
            <label htmlFor="staffing-week">Week starting (Monday)</label>
            <input id="staffing-week" type="date" step="7" value={weekStart} disabled={busy} onChange={(e) => setWeekStart(e.target.value)} />
          </div>
          <div className="fld">
            <label htmlFor="staffing-target">Configuration</label>
            <select id="staffing-target" value={target} disabled={busy} onChange={(e) => { setTarget(e.target.value); setMessage(null); }}>
              <option value="WEEK">This week only</option>
              <option value="TEMPLATE">Default weekly template</option>
            </select>
          </div>
        </div>

        {data && target === 'WEEK' && (
          <p className={data.lockReason ? 'form-message' : 'muted'}>
            {data.lockReason ||
              (data.weekHasOwnConfiguration ? 'This week has its own configuration.' : 'This week follows the default template until you save it.')}
          </p>
        )}
        {data && target === 'TEMPLATE' && (
          <p className="muted">Used by every week without its own configuration. Published schedules keep their numbers.</p>
        )}
        {!data && !message && <p>Loading…</p>}

        {data && grid && (
          <>
            {target === 'WEEK' && editable && (
              <div className="row actions">
                <button type="button" disabled={busy} onClick={() => fill(data.template, 'Default template loaded.')}>Load default template</button>
                <button type="button" disabled={busy} onClick={() => fill(data.previousWeek, `Copied from the week of ${formatDate(addDays(weekStart, -7))}.`)}>
                  Copy from previous week
                </button>
              </div>
            )}
            <div className="table-scroll">
              <table className="matrix">
                <thead>
                  <tr>
                    <th scope="col">Shift</th><th scope="col">Position</th>
                    {DAY_NUMBERS.map((d) => <th key={d} scope="col">{DAYS[d]}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {SHIFTS.map(([shiftType, name, time]) =>
                    POSITIONS.map(([position, label], i) => (
                      <tr key={`${shiftType}-${position}`}>
                        {i === 0 && <th scope="rowgroup" rowSpan={POSITIONS.length}>{name}<br /><span className="muted">{time}</span></th>}
                        <th scope="row">{label}</th>
                        {DAY_NUMBERS.map((dayOfWeek) => {
                          const key = keyOf({ dayOfWeek, shiftType, position });
                          return (
                            <td key={key}>
                              <input
                                type="number"
                                min="0"
                                max="50"
                                step="1"
                                aria-label={`${DAYS[dayOfWeek]} ${name} ${label}`}
                                aria-invalid={invalid.has(key)}
                                disabled={!editable || busy}
                                value={grid[key]}
                                onChange={(e) => setGrid({ ...grid, [key]: e.target.value })}
                              />
                              {invalid.has(key) && <span className="field-error">0–50</span>}
                            </td>
                          );
                        })}
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
            {editable && <button type="submit" disabled={busy} onClick={save}>Save staffing configuration</button>}
          </>
        )}
        <p role="status" className={message?.kind === 'error' ? 'form-message' : 'status-message'}>{busy ? 'Working…' : message?.text}</p>
      </section>

      <OfferForm onPosted={(week) => { setWeekStart(week); setPosted((n) => n + 1); }} />
      {data && <OvertimeOffers weekStart={weekStart} refresh={posted} canEdit />}
    </AppShell>
  );
}
