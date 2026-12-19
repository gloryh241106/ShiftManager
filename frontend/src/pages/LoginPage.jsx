import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { isSupabaseConfigured } from '../lib/supabase';
import { ApiError } from '../lib/api';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** S-01 Login (UC-01). */
export default function LoginPage() {
  const { user, login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/" replace />;

  async function handleSubmit(event) {
    event.preventDefault();
    setMessage('');

    // UC-01 E1: missing or malformed input is blocked before any request is sent.
    const errors = {};
    if (!email.trim()) errors.email = 'Enter your email address.';
    else if (!EMAIL_PATTERN.test(email.trim())) errors.email = 'Enter a valid email address.';
    if (!password) errors.password = 'Enter your password.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setBusy(true);
    try {
      await login(email.trim(), password);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setMessage('This account is disabled or has no role. Contact your Manager.'); // UC-01 E3
      } else if (err?.status === 429) {
        setMessage(err.message); // UC-01 E4: retry message from the authentication service
      } else if (err?.name === 'AuthRetryableFetchError' || err instanceof TypeError) {
        setMessage('Login is temporarily unavailable. Please try again later.'); // UC-01 E5
      } else {
        setMessage('Invalid email or password.'); // UC-01 E2: does not say which field is wrong
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <header className="prototype-header">
        <div className="prototype-header-inner login-header-inner">
          <strong className="logo">ShiftManager</strong>
        </div>
      </header>
      <main className="prototype-main login">
        <h1>Log in to ShiftManager</h1>
        <div className="card login-card">
          <form onSubmit={handleSubmit} noValidate aria-describedby="login-message">
            <div className="fld">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'email-error' : undefined}
              />
              {fieldErrors.email && <p id="email-error" className="field-error">{fieldErrors.email}</p>}
            </div>

            <div className="fld">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={fieldErrors.password ? 'password-error' : undefined}
              />
              {fieldErrors.password && <p id="password-error" className="field-error">{fieldErrors.password}</p>}
            </div>

            <button className="login-submit" type="submit" disabled={busy || !isSupabaseConfigured}>
              {busy ? 'Logging in…' : 'Log In'}
            </button>
            <p id="login-message" role="alert" className="form-message">
              {!isSupabaseConfigured ? 'Supabase is not configured: copy frontend/.env.example to frontend/.env.' : message}
            </p>
          </form>
        </div>
        <div className="card login-note">
          <p className="muted sm">Accounts are created in advance. If you cannot log in, contact your Manager.</p>
        </div>
      </main>
    </div>
  );
}
