import { useEffect, useState } from 'react';
import AppShell from '../components/AppShell';
import { api } from '../lib/api';
import { POSITIONS, POSITION_LABEL } from '../lib/schedule';

// S-09 Employee Account Management (UC-02; FR-19). Manager only; the API enforces the role and team.

const EMPTY = { fullName: '', email: '', qualifications: [], targetHoursPerWeek: '40' };

export default function AccountsPage() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState(null); // the account being edited, or null for a new one
  const [errors, setErrors] = useState({});
  const [confirming, setConfirming] = useState(null); // the account whose status is about to change
  const [message, setMessage] = useState(null); // { kind: 'error' | 'ok', text }
  const [link, setLink] = useState(null); // { name, url }
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    api('/accounts')
      .then(setData)
      .catch((e) => setMessage({ kind: 'error', text: e.message }))
      .finally(() => setBusy(false));
  }, []);

  function startCreate() {
    setEditing(null);
    setForm(EMPTY);
    setErrors({});
  }

  function startEdit(account) {
    setEditing(account);
    setForm({ ...account, targetHoursPerWeek: String(account.targetHoursPerWeek) });
    setErrors({});
    setMessage(null);
    document.getElementById('account-name')?.focus();
  }

  /** Runs a request that returns the updated list; a stale account reloads the list (UC-02 E5). */
  async function run(request, onDone) {
    setBusy(true);
    setMessage(null);
    setLink(null);
    try {
      const result = await request();
      if (result.accounts) setData(result);
      onDone(result);
    } catch (err) {
      setErrors(err.details?.fields || {});
      setMessage({ kind: 'error', text: err.message });
      if (err.code === 'STALE_ACCOUNT') {
        startCreate();
        await api('/accounts').then(setData).catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  }

  const showLink = (name, { token, type }) =>
    setLink({ name, url: `${window.location.origin}/set-password#token=${encodeURIComponent(token)}&type=${type}` });

  function save(event) {
    event.preventDefault();
    const body = {
      fullName: form.fullName,
      qualifications: form.qualifications,
      targetHoursPerWeek: form.targetHoursPerWeek === '' ? null : Number(form.targetHoursPerWeek),
    };
    const name = form.fullName.trim();
    const request = editing
      ? () => api(`/accounts/${editing.userId}`, { method: 'PUT', body: JSON.stringify({ ...body, revision: editing.revision }) })
      : () => api('/accounts', { method: 'POST', body: JSON.stringify({ ...body, email: form.email }) });
    run(request, (result) => {
      setMessage({ kind: 'ok', text: 'Employee account saved.' });
      startCreate();
      if (result.passwordLink) showLink(name, result.passwordLink);
    });
  }

  function changeStatus() {
    const { userId, fullName, isActive, revision } = confirming;
    run(
      () => api(`/accounts/${userId}/status`, { method: 'PUT', body: JSON.stringify({ isActive: !isActive, revision }) }),
      ({ upcomingShifts }) => {
        const warning =
          isActive && upcomingShifts > 0
            ? ` ${upcomingShifts} upcoming shift(s) still name this employee. Revise them in Weekly Scheduling.`
            : '';
        setMessage({ kind: 'ok', text: `${fullName} is now ${isActive ? 'Inactive' : 'Active'}.${warning}` });
        if (editing?.userId === userId) startCreate();
      },
    );
    setConfirming(null);
  }

  const toggleQualification = (key, checked) =>
    setForm((prev) => ({
      ...prev,
      qualifications: checked ? [...prev.qualifications, key] : prev.qualifications.filter((q) => q !== key),
    }));

  const fieldError = (name) => errors[name] && <p id={`${name}-error`} className="field-error">{errors[name]}</p>;
  const described = (name) => ({
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `${name}-error` : undefined,
  });

  return (
    <AppShell>
      <h1>S-09 Employee Account Management</h1>
      <p role="status" className={message?.kind === 'error' ? 'form-message' : 'status-message'}>
        {busy ? 'Working…' : message?.text}
      </p>

      {link && (
        <div className="confirm" role="region" aria-label="Password link">
          <label htmlFor="password-link">Password link for {link.name}</label>
          <input id="password-link" type="text" readOnly value={link.url} onFocus={(e) => e.target.select()} />
          <p className="muted sm">
            Send this link to the employee only. It works once and lets them set their own password. No email was sent.
          </p>
          <button type="button" onClick={() => navigator.clipboard?.writeText(link.url)}>Copy link</button>
          <button type="button" className="secondary" onClick={() => setLink(null)}>Close</button>
        </div>
      )}

      {confirming && (
        <div className="confirm" role="alertdialog" aria-labelledby="status-title">
          <p id="status-title">
            <strong>{confirming.isActive ? 'Deactivate' : 'Activate'} {confirming.fullName}?</strong>{' '}
            {confirming.isActive
              ? 'The employee can no longer use ShiftManager. Their schedule and absence history is kept.'
              : 'The employee can use ShiftManager again.'}
          </p>
          <button type="button" autoFocus onClick={changeStatus} disabled={busy}>
            {confirming.isActive ? 'Deactivate' : 'Activate'}
          </button>
          <button type="button" className="secondary" onClick={() => setConfirming(null)}>Cancel</button>
        </div>
      )}

      {data && (
        <section className="card">
          <h2>Team Employee accounts</h2>
          <p className="muted">{data.teamName}: {data.accounts.length} employee account(s).</p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Name</th><th>Email</th><th>Qualifications</th><th>Target</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.userId}>
                    <td>{a.fullName}</td>
                    <td>{a.email}</td>
                    <td>{a.qualifications.map((q) => POSITION_LABEL[q] || q).join(', ')}</td>
                    <td>{a.targetHoursPerWeek} h/week</td>
                    <td><span className={`change ${a.isActive ? 'new' : ''}`}>{a.isActive ? 'Active' : 'Inactive'}</span></td>
                    <td>
                      <div className="row actions">
                        <button type="button" disabled={busy} onClick={() => startEdit(a)} aria-label={`Edit ${a.fullName}`}>Edit</button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirming(a)}
                          aria-label={`${a.isActive ? 'Deactivate' : 'Activate'} ${a.fullName}`}
                        >
                          {a.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                        {a.isActive && (
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`New password link for ${a.fullName}`}
                            onClick={() =>
                              run(
                                () => api(`/accounts/${a.userId}/password-link`, { method: 'POST' }),
                                (result) => showLink(a.fullName, result.passwordLink),
                              )
                            }
                          >
                            Password link
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && (
        <section className="card">
          <h2>{editing ? `Edit account: ${editing.fullName}` : 'Create Employee account'}</h2>
          <form onSubmit={save} noValidate>
            <div className="fld">
              <label htmlFor="account-name">Name</label>
              <input
                id="account-name"
                type="text"
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                {...described('fullName')}
              />
              {fieldError('fullName')}
            </div>
            <div className="fld">
              <label htmlFor="account-email">Email</label>
              <input
                id="account-email"
                type="email"
                value={form.email}
                readOnly={Boolean(editing)}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                {...described('email')}
              />
              {editing && <p className="muted sm">The email is the login name and cannot be changed here.</p>}
              {fieldError('email')}
            </div>
            <div className="fld">
              <label htmlFor="account-team">Team</label>
              <input id="account-team" type="text" readOnly value={data.teamName} />
              <p className="muted sm">Set from your own team. Accounts created here always receive the Employee role.</p>
            </div>
            <fieldset className="fld plain" {...described('qualifications')}>
              <legend>Work qualifications</legend>
              {POSITIONS.map(([key, label]) => (
                <label key={key} className="check">
                  <input
                    type="checkbox"
                    checked={form.qualifications.includes(key)}
                    onChange={(e) => toggleQualification(key, e.target.checked)}
                  />
                  {label}
                </label>
              ))}
              {fieldError('qualifications')}
            </fieldset>
            <div className="fld">
              <label htmlFor="account-target">Target hours per week</label>
              <input
                id="account-target"
                type="number"
                min="0"
                max="48"
                value={form.targetHoursPerWeek}
                onChange={(e) => setForm({ ...form, targetHoursPerWeek: e.target.value })}
                {...described('targetHoursPerWeek')}
              />
              {fieldError('targetHoursPerWeek')}
            </div>
            <div className="row">
              <button type="submit" disabled={busy}>Save account</button>
              <button type="button" onClick={startCreate} disabled={busy}>Cancel</button>
            </div>
          </form>
        </section>
      )}
    </AppShell>
  );
}
