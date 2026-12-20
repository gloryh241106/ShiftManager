import { useCallback, useEffect, useState } from 'react';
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

/**
 * Loads a roster view for the selected week. Without a selection the API picks the current or next
 * published week. A late response for a week that is no longer selected is ignored.
 */
function useRoster(path) {
  const [week, setWeek] = useState('');
  const [versionNumber, setVersionNumber] = useState(''); // '' is the current version
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let ignore = false;
    setError('');
    const query = [week && `weekStart=${week}`, versionNumber && `version=${versionNumber}`].filter(Boolean).join('&');
    api(query ? `${path}?${query}` : path)
      .then((result) => { if (!ignore) setData(result); })
      .catch((e) => {
        if (ignore) return;
        setData(null);
        setError(e.message);
      });
    return () => { ignore = true; };
  }, [path, week, versionNumber, reloads]);
  const selectWeek = (value) => {
    if (value === week) return; // nothing to load
    setData((prev) => prev && { weeks: prev.weeks, loading: true });
    setWeek(value);
    setVersionNumber('');
  };
  const selectVersion = (number, ofWeek) => {
    setWeek(ofWeek);
    setVersionNumber(number);
  };
  const reload = useCallback(() => setReloads((n) => n + 1), []);
  return { data, error, setError, week, selectWeek, selectVersion, reload };
}

function WeekPicker({ data, week, onChange, pendingWeeks = [] }) {
  if (!data?.weeks?.length) return null;
  const shown = week || data.weekStart || data.version?.week_start || '';
  return (
    <div className="row week-picker">
      <label htmlFor="roster-week">Week starting</label>
      <select id="roster-week" value={shown} onChange={(e) => onChange(e.target.value)}>
        {data.weeks.map((w) => (
          <option key={w} value={w}>
            {dateOnly(w)}{pendingWeeks.includes(w) ? ' (to acknowledge)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}

export function MySchedulePage() {
  const { data, error, week, selectWeek, selectVersion } = useRoster('/roster/my');
  return (
    <Page title="S-02 My Schedule">
      {error && <p className="form-message">{error}</p>}
      {((!data && !error) || data?.loading) && <p>Loading…</p>}
      <WeekPicker data={data} week={week} onChange={selectWeek} />
      {data && !data.loading && (
        <>
          {!data.version && <p>No published schedule.</p>}
          {data.version && (
            <div className="row week-picker">
              <label htmlFor="roster-version">Version</label>
              <select
                id="roster-version"
                value={data.version.version_number}
                onChange={(e) => selectVersion(e.target.value, data.version.week_start)}
              >
                {data.versions.map((v) => (
                  <option key={v.version_id} value={v.version_number}>
                    {v.version_number} ({v.is_current ? 'current official version' : 'replaced'})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="table-scroll">
            <table>
              <thead><tr><th>Date</th><th>Shift</th><th>Time</th><th>Position</th></tr></thead>
              <tbody>
                {data.assignments.map((row) => (
                  <tr key={`${row.slot_id}-${row.effective_start}`}>
                    <td>{dateOnly(row.shift_date)}</td>
                    <td>{row.shift_type}</td>
                    <td>{dateTime(row.effective_start)}–{dateTime(row.effective_end)}</td>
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
  const { data, error, setError, week, selectWeek, reload } = useRoster('/roster/updates');
  const [saving, setSaving] = useState(false);
  async function acknowledge() {
    setSaving(true);
    try {
      // Stay on this week after the reload, so that the Employee sees the recorded acknowledgement.
      await api(`/roster/versions/${data.version.version_id}/acknowledge`, { method: 'POST' });
      if (week) reload();
      else selectWeek(data.weekStart);
    } catch (e) {
      setError(e.message || 'Unable to acknowledge this schedule update.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Page title="S-03 Schedule Updates">
      {error && <p className="form-message">{error}</p>}
      {((!data && !error) || data?.loading) && <p>Loading…</p>}
      <WeekPicker data={data} week={week} onChange={selectWeek} pendingWeeks={data?.pendingWeeks} />
      {data && !data.loading && !data.version && <p>No schedule update needs your acknowledgement.</p>}
      {data?.version && (
        <>
          <p>
            Official version {data.version.version_number}
            {data.acknowledgement?.status === 'NOT_REQUIRED'
              ? ' · no change for you, so no acknowledgement is needed'
              : data.comparedWithVersion
              ? ` · changes since version ${data.comparedWithVersion}, the last one you acknowledged`
              : ' · first update for you to acknowledge in this week'}
          </p>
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
                      <td>{row.position || '—'}</td>
                      <td><span className={`change ${changeType.toLowerCase()}`}>{changeType}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.acknowledgement?.acknowledged_at && (
            <p className="success">
              {data.acknowledgement.status === 'NOT_REQUIRED' && `Version ${data.comparedWithVersion}: `}
              Acknowledged at {dateTime(data.acknowledgement.acknowledged_at)}.
            </p>
          )}
          {data.acknowledgement?.status === 'PENDING' && <button type="button" onClick={acknowledge} disabled={saving}>I have reviewed and acknowledge</button>}
        </>
      )}
    </Page>
  );
}

export function TeamSchedulePage() {
  const { data, error, week, selectWeek } = useRoster('/roster/team');
  return (
    <Page title="S-05 Team Schedule">
      {error && <p className="form-message">{error}</p>}
      {((!data && !error) || data?.loading) && <p>Loading…</p>}
      <WeekPicker data={data} week={week} onChange={selectWeek} />
      {data && !data.loading && (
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
  const { data, error, week, selectWeek } = useRoster('/roster/boss-overview');
  return (
    <Page title="S-08 Staffing Overview">
      {error && <p className="form-message">{error}</p>}
      {((!data && !error) || data?.loading) && <p>Loading…</p>}
      <WeekPicker data={data} week={week} onChange={selectWeek} />
      {data && !data.loading && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Team</th><th>Version</th><th>Coverage</th><th>Uncovered</th><th>Absences</th><th>Pending acknowledgements</th></tr></thead>
            <tbody>
              {data.teams.map((team) => (
                <tr key={team.team_id}>
                  <td>{team.team_name}</td>
                  <td>{team.version_number || '—'}</td>
                  <td>{team.required_slots ? `${team.assigned_slots}/${team.required_slots}` : '—'}</td>
                  <td>{team.version_id ? team.required_slots - team.assigned_slots : '—'}</td>
                  <td>{team.absences ?? 0}</td>
                  <td>{team.pending_acknowledgements ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && !data.loading && (
        <>
          <h2>Workload</h2>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Team</th><th>Employee</th><th>Scheduled hours</th><th>Night shifts</th></tr></thead>
              <tbody>
                {data.workload.map((row) => (
                  <tr key={row.user_id}>
                    <td>{data.teams.find((team) => team.team_id === row.team_id)?.team_name}</td>
                    <td>{row.full_name}</td>
                    <td>{Math.round(row.hours * 10) / 10}</td>
                    <td>{row.nights}</td>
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
