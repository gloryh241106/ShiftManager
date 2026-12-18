import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import AppShell from '../components/AppShell';

// F03 screens share authenticated page shell and call the roster API.
function Page({ title, children }) {
  return (
    <AppShell mainClassName="f03">
      <h1>{title}</h1>
      {children}
    </AppShell>
  );
}

function dateTime(value) {
  return value ? new Date(value).toLocaleString() : '—';
}

function dateOnly(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

export function MySchedulePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/roster/my').then(setData).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="S-02 My Schedule">
      {error && <p className="form-message">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <p>{data.version ? `Official version ${data.version.version_number}` : 'No published schedule.'}</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Date</th><th>Shift</th><th>Time</th><th>Position</th></tr></thead>
              <tbody>
                {data.assignments.map((row) => (
                  <tr key={row.slot_id}>
                    <td>{dateOnly(row.shift_date)}</td>
                    <td>{row.shift_type}</td>
                    <td>{dateTime(row.shift_start)}–{dateTime(row.shift_end)}</td>
                    <td>{row.position}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Page>
  );
}

export function ScheduleUpdatesPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  async function load() {
    try {
      setError('');
      const response = await api('/roster/updates');
      setData({
        ...response,
        changes: Array.isArray(response?.changes) ? response.changes : [],
        acknowledgement: response?.acknowledgement || null,
      });
    } catch (e) {
      setError(e.message || 'Unable to load schedule updates.');
      setData(null);
    }
  }
  useEffect(() => { load(); }, []);
  async function acknowledge() {
    try {
      // The API updates schedule_acknowledgements for the authenticated Employee.
      await api(`/roster/versions/${data.version.version_id}/acknowledge`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e.message || 'Unable to acknowledge this schedule update.');
    }
  }
  return (
    <Page title="S-03 Schedule Updates">
      {error && <p className="form-message">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data?.version && (
        <>
          <p>Official version {data.version.version_number}</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Date</th><th>Shift</th><th>Position</th><th>Status</th></tr></thead>
              <tbody>
                {data.changes.map((row, index) => {
                  const changeType = typeof row.type === 'string' ? row.type : 'CHANGED';
                  return (
                    <tr key={`${row.slot_id || index}-${changeType}`}>
                      <td>{dateOnly(row.shift_date)}</td>
                      <td>{row.shift_type || '—'}</td>
                      <td>{row.assignment_position || row.position || '—'}</td>
                      <td><span className={`change ${changeType.toLowerCase()}`}>{changeType}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.acknowledgement?.status === 'ACKNOWLEDGED'
            ? <p className="success">Acknowledged at {dateTime(data.acknowledgement.acknowledged_at)}.</p>
            : <button type="button" onClick={acknowledge}>I have reviewed and acknowledge</button>}
        </>
      )}
    </Page>
  );
}

export function TeamSchedulePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/roster/team').then(setData).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="S-05 Team Schedule">
      {error && <p className="form-message">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <p>{data.version ? `Official version ${data.version.version_number}` : 'No published schedule.'}</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Employee</th><th>Assignments</th><th>Acknowledgement</th></tr></thead>
              <tbody>
                {data.employees.map((employee) => (
                  <tr key={employee.user_id}>
                    <td>{employee.full_name || employee.email}</td>
                    <td>{data.assignments.filter((a) => a.employee_id === employee.user_id).map((a) => `${dateOnly(a.shift_date)} ${a.shift_type}`).join(', ') || '—'}</td>
                    <td>{employee.acknowledgement_status}{employee.acknowledged_at ? ` (${dateTime(employee.acknowledged_at)})` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Page>
  );
}

export function BossOverviewPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/roster/boss-overview').then(setData).catch((e) => setError(e.message));
  }, []);
  return (
    <Page title="S-08 Staffing Overview">
      {error && <p className="form-message">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Team</th><th>Version</th><th>Coverage</th><th>Pending acknowledgements</th></tr></thead>
            <tbody>
              {data.teams.map((team) => (
                <tr key={team.team_id}>
                  <td>{team.team_name}</td>
                  <td>{team.version_number || '—'}</td>
                  <td>{team.required_slots ? `${team.assigned_slots}/${team.required_slots}` : '—'}</td>
                  <td>{team.pending_acknowledgements ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
