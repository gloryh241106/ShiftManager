import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { POSITION_LABEL, formatDate } from '../lib/schedule';

const STATUS_LABEL = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn' };

function TermsForm({ offer, busy, onSave, onClose }) {
  const [terms, setTerms] = useState({ location: offer.location, duties: offer.duties, note: offer.note });
  const field = (name, label) => (
    <div className="fld">
      <label htmlFor={`${name}-${offer.offerId}`}>{label}</label>
      <input
        id={`${name}-${offer.offerId}`}
        type="text"
        value={terms[name]}
        onChange={(e) => setTerms({ ...terms, [name]: e.target.value })}
      />
    </div>
  );
  return (
    <div className="confirm">
      {field('location', 'Location')}
      {field('duties', 'Duties')}
      {field('note', 'Informational compensation note')}
      <p className="muted sm">Changed terms need a new sign-up and approval from every employee.</p>
      <button type="button" disabled={busy} onClick={() => onSave(terms)}>Save terms</button>
      <button type="button" className="secondary" onClick={onClose}>Close</button>
    </div>
  );
}

/**
 * Overtime offers of a week with sign-ups and eligibility (FR-22, AC-45 to AC-47), for the Manager on
 * S-04 and S-11. `refresh` reloads the list when the schedule or the offers of the page changed.
 */
export default function OvertimeOffers({ weekStart, refresh, canEdit = false }) {
  const [offers, setOffers] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [cancelling, setCancelling] = useState(null);

  useEffect(() => {
    let ignore = false;
    setOffers(null);
    setMessage(null);
    api(`/overtime/${weekStart}`)
      .then((r) => { if (!ignore) setOffers(r.offers); })
      .catch((e) => { if (!ignore) setMessage({ kind: 'error', text: e.message }); });
    return () => { ignore = true; };
  }, [weekStart, refresh]);

  async function run(path, options, text) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api(path, options);
      if (result.weekStart === weekStart) setOffers(result.offers);
      setEditing(null);
      setCancelling(null);
      setMessage({ kind: 'ok', text });
    } catch (err) {
      setMessage({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="overtime-title">
      <h2 id="overtime-title">Overtime sign-ups and eligibility</h2>
      <p role="status" className={message?.kind === 'error' ? 'form-message' : 'status-message'}>{message?.text}</p>
      {offers === null && !message && <p>Loading…</p>}
      {offers?.length === 0 && <p>No overtime offer has been posted for this week.</p>}
      {offers?.map((offer) => {
        const name = `${formatDate(offer.date)} ${offer.startTime}–${offer.endTime}`;
        const locked = offer.started || offer.signups.some((s) => s.assigned);
        return (
          <article className="offer" key={offer.offerId}>
            <h3>{name}: {offer.headcount} × {POSITION_LABEL[offer.position] || offer.position}</h3>
            <p>Location: {offer.location} · Duties: {offer.duties} · Note: {offer.note || 'None'}</p>
            {canEdit && !locked && editing !== offer.offerId && (
              <div className="row actions">
                <button type="button" disabled={busy} onClick={() => setEditing(offer.offerId)}>Change terms</button>
                <button type="button" disabled={busy} onClick={() => setCancelling(offer.offerId)}>Cancel offer</button>
              </div>
            )}
            {editing === offer.offerId && (
              <TermsForm
                offer={offer}
                busy={busy}
                onClose={() => setEditing(null)}
                onSave={(terms) =>
                  run(`/overtime/offers/${offer.offerId}`, { method: 'PUT', body: JSON.stringify(terms) }, 'Overtime terms saved.')
                }
              />
            )}
            {cancelling === offer.offerId && (
              <div className="confirm" role="alertdialog" aria-label={`Cancel the overtime offer of ${name}?`}>
                <p><strong>Cancel the overtime offer of {name}?</strong> Its sign-ups no longer count.</p>
                <button
                  type="button"
                  autoFocus
                  disabled={busy}
                  onClick={() => run(`/overtime/offers/${offer.offerId}`, { method: 'DELETE' }, 'Overtime offer cancelled.')}
                >
                  Cancel offer
                </button>
                <button type="button" className="secondary" onClick={() => setCancelling(null)}>Keep it</button>
              </div>
            )}
            {offer.signups.length === 0 ? (
              <p className="muted">No sign-ups yet.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Employee</th><th>Sign-up</th><th>Eligibility</th><th>Decision</th></tr></thead>
                  <tbody>
                    {offer.signups.map((s) => (
                      <tr key={s.signupId}>
                        <td>{s.fullName}</td>
                        <td>
                          {s.assigned ? 'Approved, in the published schedule' : STATUS_LABEL[s.status]}
                          {!s.termsCurrent && ' (the terms changed; a new sign-up is needed)'}
                        </td>
                        <td>{s.reasons.length > 0 ? `Blocked: ${s.reasons.join(' ')}` : 'All limits met'}</td>
                        <td>
                          {s.status === 'PENDING' && !offer.started ? (
                            <div className="row actions">
                              {[['APPROVED', 'Approve'], ['REJECTED', 'Reject']].map(([decision, label]) => (
                                <button
                                  key={decision}
                                  type="button"
                                  disabled={busy || (decision === 'APPROVED' && !s.termsCurrent)}
                                  aria-label={`${label} ${s.fullName}`}
                                  onClick={() =>
                                    run(
                                      `/overtime/offers/${offer.offerId}/signups/${s.signupId}`,
                                      { method: 'PUT', body: JSON.stringify({ decision }) },
                                      `Sign-up of ${s.fullName} ${decision.toLowerCase()}.`,
                                    )
                                  }
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          ) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
