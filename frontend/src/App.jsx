import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import LoginPage from './pages/LoginPage';
import HomePage from './pages/HomePage';
import { MySchedulePage, ScheduleUpdatesPage, TeamSchedulePage, BossOverviewPage } from './pages/F03Pages';
import { ReportAbsencePage, AbsenceCoveragePage } from './pages/F04Pages';
import SchedulingPage from './pages/SchedulingPage';

function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <p className="loading">Loading…</p>;
  return user ? children : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <HomePage />
          </RequireAuth>
        }
      />
      <Route path="/schedule/my" element={<RequireAuth><MySchedulePage /></RequireAuth>} />
      <Route path="/schedule/updates" element={<RequireAuth><ScheduleUpdatesPage /></RequireAuth>} />
      <Route path="/schedule/team" element={<RequireAuth><TeamSchedulePage /></RequireAuth>} />
      <Route path="/schedule/overview" element={<RequireAuth><BossOverviewPage /></RequireAuth>} />
      <Route path="/coverage/report" element={<RequireAuth><ReportAbsencePage /></RequireAuth>} />
      <Route path="/coverage/manage" element={<RequireAuth><AbsenceCoveragePage /></RequireAuth>} />
      <Route
        path="/scheduling"
        element={
          <RequireAuth>
            <SchedulingPage />
          </RequireAuth>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
