import { useEffect, useRef, useState } from 'react';
import AppShell from '../components/AppShell';
import { api } from '../lib/api';
import { DAY_NUMBERS, DAYS, POSITION_LABEL, SHIFTS, addDays, formatDate } from '../lib/schedule';

// S-10 Availability and Overtime Sign-up (UC-03; FR-20, FR-22). Availability is never overtime consent (BR-07).

const CHOICES = [['AVAILABLE', 'Available'], ['UNAVAILABLE', 'Unavailable'], ['PREFER_NOT', 'Prefer Not']];
const SIGNUP_LABEL = { PENDING: 'Pending approval', APPROVED: 'Approved', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn' };

/** What the Employee can do with one offer, from their latest sign-up. */
function signupState({ signup, started }) {
  if (!signup) return { label: 'Open', canSignUp: !started };
  if (signup.assigned) return { label: 'Assigned' };
  const active = ['PENDING', 'APPROVED'].includes(signup.status);
  if (!signup.termsCurrent && signup.status !== 'WITHDRAWN') {
    return { label: 'The terms changed after your sign-up. Agree again to take part', canSignUp: !started, canWithdraw: active };
  }
  return { label: SIGNUP_LABEL[signup.status], canSignUp: signup.status === 'WITHDRAWN' && !started, canWithdraw: active };
}

function Offer({ offer, busy, onSignUp, onWithdraw }) {
  const [agreed, setAgreed] = useState(false);
  const { label, canSignUp, canWithdraw } = signupState(offer);
  const id = `agree-${offer.offerId}`;
  return (
    <article className="offer">
      <h3>{formatDate(offer.date)}, {offer.startTime}–{offer.endTime}: {POSITION_LABEL[offer.position] || offer.position}</h3>
      <p>Location: {offer.location}</p>
      <p>Duties: {offer.duties}</p>
      <p>Informational pay note: {offer.note || 'None'}</p>
      <p><strong>Status:</strong> {label}</p>
      {canSignUp && (
        <>
          <label className="check" htmlFor={id}>
            <input id={id} type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            I agree to the specific interval, location, duties and pay note above.
          </label>
          <button type="button" disabled={busy || !agreed} onClick={() => onSignUp(offer)}>Sign up</button>
        </>
      )}
      {canWithdraw && <button type="button" disabled={busy} onClick={() => onWithdraw(offer)}>Withdraw</button>}
    </article>
  );
}

export default function AvailabilityPage() {
  const [week, setWeek] = useState(''); // empty: the API picks the first open week
  const [data, setData] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const [offers, setOffers] = useState(null);
  const [warning, setWarning] = useState('');
  const [message, setMessage] = useState(null);
  const [offerMessage, setOfferMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const shownWeek = useRef('');

  useEffect(() => {
    let ignore = false;
    if (week && week === shownWeek.current) return undefined;
    async function load() {
      setBusy(true);
      setMessage(null);
      setOfferMessage(null);
      setWarning('');
      setOffers(null);
      try {
        const availability = await api(week ? `/availability/${week}` : '/availability');
        if (ignore) return;
        shownWeek.current = availability.weekStart;
        setData(availability);
        setMatrix(availability.matrix);
        const overtime = await api(`/overtime/${availability.weekStart}`);
        if (!ignore) setOffers(overtime.offers);
      } catch (err) {
        if (!ignore) setMessage({ kind: 'error', text: err.message });
      } finally {
        if (!ignore) setBusy(false);
      }
    }
    load();
    return () => { ignore = true; };
  }, [week]);

  function show(result, text) {
    setData(result);
    setMatrix(result.matrix);
    setMessage({ kind: 'ok', text });
  }

  async function save(confirmAllUnavailable) {
    setBusy(true);
    setMessage(null);
    setWarning('');
    try {
      const result = await api(`/availability/${data.weekStart}`, {
        method: 'PUT',
        body: JSON.stringify({ matrix, confirmAllUnavailable }),
      });
      show(result, `Availability saved at ${new Date(result.submittedAt).toLocaleString()}.`);
    } catch (err) {
      if (err.code === 'ALL_UNAVAILABLE') setWarning(err.message);
      else setMessage({ kind: 'error', text: err.message }); // the entries stay in the form (UC-03 E3)
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    setMessage(null);
    try {
      show(await api(`/availability/${data.weekStart}`, { method: 'DELETE' }), 'This week uses your baseline availability again.');
    } catch (err) {
      setMessage({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function changeSignup(offer, options, text) {
    setBusy(true);
    setOfferMessage(null);
    try {
      setOffers((await api(`/overtime/offers/${offer.offerId}/signup`, options)).offers);
      setOfferMessage({ kind: 'ok', text });
    } catch (err) {
      setOfferMessage({ kind: 'error', text: err.message });
      await api(`/overtime/${data.weekStart}`).then((r) => setOffers(r.offers)).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  const textClass = (m) => (m?.kind === 'error' ? 'form-message' : 'status-message');

  return (
    <AppShell>
      <h1>S-10 Availability and Overtime Sign-up</h1>
      {!data && <p role="status" className={textClass(message)}>{message ? message.text : 'Loading…'}</p>}

      {data && (
        <section className="card">
          <h2>Availability for the target week</h2>
          <div className="fld narrow">
            <label htmlFor="availability-week">Target scheduling week</label>
            <select id="availability-week" value={week || data.weekStart} onChange={(e) => setWeek(e.target.value)} disabled={busy}>
              {data.weeks.map((w) => (
                <option key={w.weekStart} value={w.weekStart}>
                  {formatDate(w.weekStart)} – {formatDate(addDays(w.weekStart, 6))}{w.open ? '' : ' (closed)'}
                </option>
              ))}
            </select>
          </div>
          <p className="muted">
            Submission closes on the Thursday before the week at 23:59, or when scheduling starts. Status:{' '}
            <strong>
              {data.submitted ? `Submitted at ${new Date(data.submittedAt).toLocaleString()}` : 'Not submitted (baseline is used)'}
            </strong>
          </p>
          {data.lockReason && <p className="form-message">{data.lockReason} The table is read-only.</p>}

          <div className="table-scroll">
            <table className="matrix">
              <thead>
                <tr><th scope="col">Shift</th>{DAY_NUMBERS.map((d) => <th key={d} scope="col">{DAYS[d]}</th>)}</tr>
              </thead>
              <tbody>
                {SHIFTS.map(([shift, name, time]) => (
                  <tr key={shift}>
                    <th scope="row">{name}<br /><span className="muted">{time}</span></th>
                    {DAY_NUMBERS.map((d) => (
                      <td key={d}>
                        <select
                          aria-label={`${DAYS[d]} ${name}`}
                          value={matrix[d][shift]}
                          disabled={!data.editable || busy}
                          onChange={(e) => setMatrix({ ...matrix, [d]: { ...matrix[d], [shift]: e.target.value } })}
                        >
                          {CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {warning && (
            <div className="confirm" role="alertdialog" aria-labelledby="unavailable-title">
              <p id="unavailable-title"><strong>{warning}</strong> Save it anyway?</p>
              <button type="button" autoFocus onClick={() => save(true)} disabled={busy}>Save anyway</button>
              <button type="button" className="secondary" onClick={() => setWarning('')}>Go back</button>
            </div>
          )}

          {data.editable && (
            <div className="row">
              <button type="submit" onClick={() => save(false)} disabled={busy}>Save availability</button>
              {data.submitted && <button type="button" onClick={reset} disabled={busy}>Use my baseline</button>}
            </div>
          )}
          <p role="status" className={textClass(message)}>{message?.text}</p>
        </section>
      )}

      {data && (
        <section className="card">
          <h2>Voluntary overtime</h2>
          <p className="muted sm">Overtime is voluntary. Your availability above is not a consent to overtime.</p>
          <p role="status" className={textClass(offerMessage)}>{offerMessage?.text}</p>
          {offers === null && busy && <p>Loading…</p>}
          {offers?.length === 0 && <p>No overtime offer has been posted for this week.</p>}
          {offers?.map((offer) => (
            <Offer
              key={`${offer.offerId}-${offer.termsHash}-${offer.signup?.status}`}
              offer={offer}
              busy={busy}
              onSignUp={(o) =>
                changeSignup(
                  o,
                  { method: 'PUT', body: JSON.stringify({ agreed: true, termsHash: o.termsHash }) },
                  'Sign-up recorded. Manager approval is pending.',
                )
              }
              onWithdraw={(o) => changeSignup(o, { method: 'DELETE' }, 'Overtime sign-up withdrawn.')}
            />
          ))}
        </section>
      )}
    </AppShell>
  );
}
