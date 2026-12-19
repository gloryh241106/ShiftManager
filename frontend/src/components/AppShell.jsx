import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';

const NAV = {
  EMPLOYEE: [
    ['S-02 My Schedule', '/schedule/my'],
    ['S-03 Schedule Updates', '/schedule/updates'],
    ['S-06 Report Absence', '/coverage/report'],
    ['S-10 Availability & Overtime', '/availability'],
  ],
  MANAGER: [
    ['S-04 Weekly Scheduling', '/scheduling'],
    ['S-05 Team Schedule', '/schedule/team'],
    ['S-07 Absence & Coverage', '/coverage/manage'],
    ['S-09 Employee Accounts', '/accounts'],
    ['S-11 Staffing & Overtime', '/staffing'],
  ],
  BOSS: [
    ['S-05 Team Schedule', '/schedule/team'],
    ['S-08 Staffing Overview', '/schedule/overview'],
  ],
};

export default function AppShell({ children, mainClassName = '' }) {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const entries = NAV[user.role] || [];

  return (
    <div className="shell prototype-shell">
      <header className="topbar prototype-header">
        <div className="prototype-header-inner">
          <Link className="logo" to="/">ShiftManager</Link>
          <nav aria-label="Main navigation">
            <ul>
              {entries.map(([label, path]) => (
                <li key={path}>
                  <Link className={pathname === path ? 'active' : ''} aria-current={pathname === path ? 'page' : undefined} to={path}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="prototype-user">
            <span><strong>{user.fullName || user.email}</strong> · {user.role.toLowerCase()}</span>
            <button type="button" onClick={logout}>Log out</button>
          </div>
        </div>
      </header>
      <main className={`prototype-main ${mainClassName}`}>{children}</main>
    </div>
  );
}
