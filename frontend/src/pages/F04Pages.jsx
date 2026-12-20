import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import AppShell from '../components/AppShell';

// F04 pages call coverage APIs; role/identity authorization remains enforced by the backend.
function Page({ title, children }) {
  return (
    <AppShell mainClassName="f03">
      <h1>{title}</h1>
      {children}
    </AppShell>
  );
}

/** A datetime-local field holds local time without a zone, so it is converted before it is sent. */
const toIso = (local) => (local ? new Date(local).toISOString() : undefined);

function toLocalInput(iso) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function format(value) {
  return value ? new Date(value).toLocaleString() : '—';
}

const REASON_LABEL = { ILLNESS: 'Illness', FAMILY: 'Family matter', TRANSPORT: 'Transport problem', OTHER: 'Other' };

export function ReportAbsencePage() {
  const [assignments, setAssignments] = useState([]);
  const [offers, setOffers] = useState([]);
  const [absences, setAbsences] = useState([]);
  const [assignmentId, setAssignmentId] = useState('');
  const [reasonCategory, setReasonCategory] = useState('');
  const [absenceStart, setAbsenceStart] = useState('');
  const [notes, setNotes] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    const [a, o, r] = await Promise.all([
      api('/coverage/my-assignments'), api('/coverage/offers/me'), api('/coverage/my-absences'),
    ]);
    setAbsences(r.absences);
    setAssignments(a.assignments);
    setOffers(o.offers);
  }
  useEffect(() => { load().catch((e) => setMessage(e.message)); }, []);

  async function report(event) {
    event.preventDefault();
    try {
      const { reused } = await api('/coverage/absence', {
        method: 'POST',
        body: JSON.stringify({ assignmentId, reasonCategory, absenceStart: toIso(absenceStart), notes }),
      });
      setMessage(reused ? 'This absence was already reported.' : 'Absence reported.');
      await load();
    } catch (e) { setMessage(e.message); }
  }

  async function respond(offerId, status) {
    try {
      await api(`/coverage/offers/${offerId}/respond`, { method: 'POST', body: JSON.stringify({ status }) });
      setMessage(`Offer ${status.toLowerCase()}.`);
      await load();
    } catch (e) { setMessage(e.message); }
  }

  return (
    <Page title="S-06 Report Absence">
      <p role="status">{message}</p>
      <form onSubmit={report} className="f04-form">
        <label htmlFor="absence-assignment">Assigned shift</label>
        <select id="absence-assignment" value={assignmentId} onChange={(e) => setAssignmentId(e.target.value)} required>
          <option value="">Select a shift</option>
          {assignments.map((a) => <option key={a.assignment_id} value={a.assignment_id}>{a.shift_date} — {a.shift_type} — {a.position}</option>)}
        </select>
        <label htmlFor="absence-reason">Reason</label>
        <select id="absence-reason" value={reasonCategory} onChange={(e) => setReasonCategory(e.target.value)} required>
          <option value="">Select a reason</option>
          {Object.entries(REASON_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label htmlFor="absence-start">Absence start (optional)</label>
        <input id="absence-start" type="datetime-local" value={absenceStart} onChange={(e) => setAbsenceStart(e.target.value)} />
        <label htmlFor="absence-notes">Notes</label>
        <textarea id="absence-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <button type="submit">Submit absence</button>
      </form>
      <h2>Reported absences</h2>
      {absences.length === 0 && <p>No absence has been reported.</p>}
      {absences.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Shift</th><th>Absent from</th><th>Reason</th><th>Coverage</th></tr></thead>
            <tbody>
              {absences.map((r) => (
                <tr key={r.report_id}>
                  <td>{r.shift_date} — {r.shift_type} — {r.position}</td>
                  <td>{format(r.absence_start)}</td>
                  <td>{r.report_type === 'NO_SHOW' ? 'No-show recorded by the Manager' : REASON_LABEL[r.reason_category]}</td>
                  <td>{r.status.replace(/_/g, ' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2>Replacement offers</h2>
      {offers.map((offer) => (
        <div className="card f04-card" key={offer.offer_id}>
          <strong>{offer.shift_date} — {offer.shift_type} — {offer.position}</strong>
          <p>{format(offer.effective_start)} to {format(offer.effective_end)} · {offer.status}</p>
          {offer.status === 'PENDING' && (
            <div className="row">
              <button type="button" onClick={() => respond(offer.offer_id, 'ACCEPTED')}>Accept</button>
              <button type="button" onClick={() => respond(offer.offer_id, 'DECLINED')}>Decline</button>
            </div>
          )}
        </div>
      ))}
    </Page>
  );
}

export function AbsenceCoveragePage() {
  const [requests, setRequests] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [selectedRequest, setSelectedRequest] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [candidateId, setCandidateId] = useState('');
  const [effectiveStart, setEffectiveStart] = useState('');
  const [effectiveEnd, setEffectiveEnd] = useState('');
  const [noShowAssignment, setNoShowAssignment] = useState('');
  const [offers, setOffers] = useState([]);
  const [versionId, setVersionId] = useState(null); // the official version that the offers were reviewed against
  const [message, setMessage] = useState('');

  async function load() {
    const [r, a] = await Promise.all([api('/coverage/requests'), api('/coverage/team-assignments')]);
    setRequests(r.requests);
    setAssignments(a.assignments);
  }
  useEffect(() => { load().catch((e) => setMessage(e.message)); }, []);

  async function chooseRequest(requestId) {
    setSelectedRequest(requestId);
    setCandidates([]);
    setOffers([]);
    setCandidateId('');
    const request = requests.find((r) => r.request_id === requestId);
    if (!request) return;
    setEffectiveStart(toLocalInput(request.uncovered_start));
    setEffectiveEnd(toLocalInput(request.uncovered_end));
    try {
      const [candidateData, offerData] = await Promise.all([
        api(`/coverage/requests/${requestId}/candidates`),
        api(`/coverage/requests/${requestId}/offers`),
      ]);
      setCandidates(candidateData.candidates);
      setOffers(offerData.offers);
      setVersionId(offerData.versionId);
    } catch (e) { setMessage(e.message); }
  }

  async function noShow(event) {
    event.preventDefault();
    try {
      const { reused } = await api('/coverage/no-show', { method: 'POST', body: JSON.stringify({ assignmentId: noShowAssignment }) });
      setMessage(reused ? 'This absence was already recorded.' : 'No-show recorded.');
      await load();
    } catch (e) { setMessage(e.message); }
  }

  async function sendOffer(event) {
    event.preventDefault();
    try {
      await api(`/coverage/requests/${selectedRequest}/offers`, {
        method: 'POST',
        body: JSON.stringify({
          candidateId,
          effectiveStart: toIso(effectiveStart),
          effectiveEnd: toIso(effectiveEnd),
        }),
      });
      setMessage('Offer sent.');
      await chooseRequest(selectedRequest);
    } catch (e) { setMessage(e.message); }
  }

  async function changeOffer(offerId, action, done) {
    try {
      // The key makes retries identifiable to the API confirmation flow.
      const body = action === 'confirm' ? { idempotencyKey: crypto.randomUUID(), reviewedVersionId: versionId } : {};
      await api(`/coverage/offers/${offerId}/${action}`, { method: 'POST', body: JSON.stringify(body) });
      setMessage(done);
    } catch (e) { setMessage(e.message); }
    // A rejected confirmation can also change the offer, so the lists are read again in both cases.
    await load().catch((e) => setMessage(e.message));
    await chooseRequest(selectedRequest);
  }

  return (
    <Page title="S-07 Absence & Coverage">
      <p role="status">{message}</p>
      <h2>Record no-show</h2>
      <form onSubmit={noShow} className="f04-form">
        <label htmlFor="no-show-assignment">Assignment</label>
        <select id="no-show-assignment" value={noShowAssignment} onChange={(e) => setNoShowAssignment(e.target.value)} required>
          <option value="">Select assignment</option>
          {assignments.map((a) => <option key={a.assignment_id} value={a.assignment_id}>{a.full_name} — {a.shift_date} — {a.shift_type}</option>)}
        </select>
        <button type="submit">Record no-show</button>
      </form>

      <h2>Coverage requests</h2>
      <label htmlFor="coverage-request">Request</label>
      <select id="coverage-request" value={selectedRequest} onChange={(e) => chooseRequest(e.target.value)}>
        <option value="">Select request</option>
        {requests.map((r) => <option key={r.request_id} value={r.request_id}>{r.shift_date} — {r.shift_type} — {r.position} — {r.absent_full_name} — {r.status}</option>)}
      </select>

      {selectedRequest && (
        <>
          <form onSubmit={sendOffer} className="f04-form">
            <label htmlFor="candidate">Eligible candidate</label>
            <select id="candidate" value={candidateId} onChange={(e) => setCandidateId(e.target.value)} required>
              <option value="">Select candidate</option>
              {candidates.map((c) => <option key={c.userId} value={c.userId}>{c.fullName}</option>)}
            </select>
            <label htmlFor="effective-start">Effective start</label>
            <input id="effective-start" type="datetime-local" value={effectiveStart} onChange={(e) => setEffectiveStart(e.target.value)} required />
            <label htmlFor="effective-end">Effective end</label>
            <input id="effective-end" type="datetime-local" value={effectiveEnd} onChange={(e) => setEffectiveEnd(e.target.value)} required />
            <button type="submit">Send offer</button>
          </form>
          <h3>Offers</h3>
          {offers.map((offer) => (
            <div className="card f04-card" key={offer.offer_id}>
              <strong>{offer.full_name}</strong>
              <p>{format(offer.effective_start)} to {format(offer.effective_end)} · {offer.status}</p>
              {['PENDING', 'ACCEPTED'].includes(offer.status) && (
                <div className="row">
                  {offer.status === 'ACCEPTED' && (
                    <button type="button" onClick={() => changeOffer(offer.offer_id, 'confirm', 'Replacement confirmed.')}>Confirm replacement</button>
                  )}
                  <button type="button" onClick={() => changeOffer(offer.offer_id, 'cancel', 'Offer cancelled.')}>Cancel offer</button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </Page>
  );
}
