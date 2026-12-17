import { useAuth } from '../auth/AuthContext';

// Menu entries per role (FR-02). Screens are added as the features are built.
const MENU = {
  EMPLOYEE: ['S-02 My Schedule', 'S-03 Schedule Updates', 'S-06 Report Absence', 'S-10 Availability and Overtime'],
  MANAGER: ['S-04 Weekly Scheduling', 'S-05 Team Schedule', 'S-07 Absence and Coverage', 'S-09 Employee Accounts', 'S-11 Staffing Configuration'],
  BOSS: ['S-05 Team Schedule', 'S-08 Staffing Overview'],
};

/** Landing page after login: shows the functions of the user's role only. */
export default function HomePage() {
  const { user, logout } = useAuth();

  return (
    <div className="shell">
      <header className="topbar">
        <strong>ShiftManager</strong>
        <span>
          {user.fullName || user.email} ({user.role.toLowerCase()})
        </span>
        <button type="button" onClick={logout}>
          Log out
        </button>
      </header>
      <main>
        <h1>Welcome</h1>
        <nav aria-label="Main menu">
          <ul>
            {(MENU[user.role] || []).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </nav>
      </main>
    </div>
  );
}
