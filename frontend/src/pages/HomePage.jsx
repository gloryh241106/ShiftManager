import { useAuth } from '../auth/AuthContext';
import AppShell from '../components/AppShell';

/** Landing page after login: shows the functions of the user's role only. */
export default function HomePage() {
  const { user } = useAuth();

  return (
    <AppShell>
      <h1>Welcome</h1>
      <div className="card">
        <p><strong>{user.fullName || user.email}</strong></p>
        <p className="muted">Role: {user.role}</p>
        <p className="muted">Use the navigation above to open the screens available to this role.</p>
      </div>
    </AppShell>
  );
}
