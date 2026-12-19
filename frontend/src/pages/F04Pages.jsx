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

export function ReportAbsencePage() {
  const [assignments, setAssignments] = useState([]);
  const [offers, setOffers] = useState([]);
  const [assignmentId, setAssignmentId] = useState('');
  const [reasonCategory, setReasonCategory] = useState('ILLNESS');
  const [absenceStart, setAbsenceStart] = useState('');
  const [notes, setNotes] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    const [a, o] = await Promise.all([api('/coverage/my-assignments'), api('/coverage/offers/me')]);
    setAssignments(a.assignments);
    setOffers(o.offers);
  }
  useEffect(() => { load().catch((e) => setMessage(e.message)); }, []);

  async function report(event) {
    event.preventDefault();
    try {
      await api('/coverage/absence', {
        method: 'POST',
        body: JSON.stringify({ assignmentId, reasonCategory, absenceStart: toIso(absenceStart), notes }),
      });
      setMessage('Absence reported.');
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
      {message && <p>{message}</p>}
      <form onSubmit={report} className="f04-form">
        <label htmlFor="absence-assignment">Assigned shift</label>
        <select id="absence-assignment" value={assignmentId} onChange={(e) => setAssignmentId(e.target.value)} required>
          <option value="">Select a shift</option>
          {assignments.map((a) => <option key={a.assignment_id} value={a.assignment_id}>{a.shift_date} — {a.shift_type} — {a.position}</option>)}
        </select>
        <label htmlFor="absence-reason">Reason</label>
        <select id="absence-reason" value={reasonCategory} onChange={(e) => setReasonCategory(e.target.value)}>
          <option value="ILLNESS">Illness</option>
          <option value="FAMILY">Family matter</option>
          <option value="TRANSPORT">Transport problem</option>
          <option value="OTHER">Other</option>
        </select>
        <label htmlFor="absence-start">Absence start (optional)</label>
        <input id="absence-start" type="datetime-local" value={absenceStart} onChange={(e) => setAbsenceStart(e.target.value)} />
        <label htmlFor="absence-notes">Notes</label>
        <textarea id="absence-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <button type="submit">Submit absence</button>
      </form>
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
    } catch (e) { setMessage(e.message); }
  }

  async function noShow(event) {
    event.preventDefault();
    try {
      await api('/coverage/no-show', { method: 'POST', body: JSON.stringify({ assignmentId: noShowAssignment }) });
      setMessage('No-show recorded.');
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

  async function confirmOffer(offerId) {
    try {
      // A fresh key makes retries identifiable to the API confirmation flow.
      const key = crypto.randomUUID();
      await api(`/coverage/offers/${offerId}/confirm`, { method: 'POST', body: JSON.stringify({ idempotencyKey: key }) });
      setMessage('Replacement confirmed.');
      await load();
      await chooseRequest(selectedRequest);
    } catch (e) { setMessage(e.message); }
  }

  return (
    <Page title="S-07 Absence & Coverage">
      {message && <p>{message}</p>}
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
              {offer.status === 'ACCEPTED' && (
                <button type="button" onClick={() => confirmOffer(offer.offer_id)}>Confirm replacement</button>
              )}
            </div>
          ))}
        </>
      )}
    </Page>
  );
}
