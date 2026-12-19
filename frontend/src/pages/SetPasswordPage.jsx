import { useState } from 'react';
import { supabase } from '../lib/supabase';

const MIN_LENGTH = 8;

/**
 * The Employee sets their own password with the single-use link from S-09. The password goes to
 * Supabase Auth only, never to the ShiftManager API (NFR-02).
 */
export default function SetPasswordPage() {
  const [link] = useState(() => new URLSearchParams(window.location.hash.slice(1)));
  const [verified, setVerified] = useState(false); // the link works once; a second attempt reuses its session
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const valid = supabase && link.get('token') && ['invite', 'recovery'].includes(link.get('type'));

  async function submit(event) {
    event.preventDefault();
    setMessage('');
    if (password.length < MIN_LENGTH) return setMessage(`Use at least ${MIN_LENGTH} characters.`);
    if (password !== repeat) return setMessage('The two passwords are different.');
    setBusy(true);
    try {
      if (!verified) {
        const { error } = await supabase.auth.verifyOtp({ token_hash: link.get('token'), type: link.get('type') });
        if (error) return setMessage('This link has expired or was already used. Ask your Manager for a new one.');
        setVerified(true);
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return setMessage(error.message);
      await supabase.auth.signOut();
      setDone(true);
    } catch {
      setMessage('The password could not be saved. Please try again later.');
    } finally {
      setBusy(false);
    }
    return undefined;
  }

  return (
    <div className="login-page">
      <header className="prototype-header">
        <div className="prototype-header-inner login-header-inner">
          <strong className="logo">ShiftManager</strong>
        </div>
      </header>
      <main className="prototype-main login">
        <h1>Set your password</h1>
        <div className="card login-card">
          {done && (
            <>
              <p role="status" className="success">Your password is saved.</p>
              {/* A full page load, so that an account that was open in this browser is not shown any more. */}
              <a href="/login">Go to login</a>
            </>
          )}
          {!done && !valid && <p className="form-message">This link is not complete. Ask your Manager for a new one.</p>}
          {!done && valid && (
            <form onSubmit={submit} noValidate>
              <div className="fld">
                <label htmlFor="new-password">New password</label>
                <input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby="password-message"
                />
              </div>
              <div className="fld">
                <label htmlFor="repeat-password">Repeat the new password</label>
                <input
                  id="repeat-password"
                  type="password"
                  autoComplete="new-password"
                  value={repeat}
                  onChange={(e) => setRepeat(e.target.value)}
                  aria-describedby="password-message"
                />
              </div>
              <button className="login-submit" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
              <p id="password-message" role="alert" className="form-message">{message}</p>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
