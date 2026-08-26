// frontend/src/components/SignupForm.tsx
import { useState } from 'react';

export interface SignupFormProps {
  status: 'loading' | 'unauthenticated' | 'authenticated';
  error: string | null;
  onSignUp: (email: string, password: string) => Promise<void>;
  onSwitchToLogin: () => void;
}

export function SignupForm({ status, error, onSignUp, onSwitchToLogin }: SignupFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const isLoading = status === 'loading';

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLocalError(null);
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match');
      return;
    }
    onSignUp(email, password);
  }

  const displayedError = localError ?? error;

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '0.5rem',
    border: '1px solid var(--color-border-field)',
    borderRadius: '4px',
    fontFamily: 'monospace',
    fontSize: '0.875rem',
    boxSizing: 'border-box',
  };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      alignItems: 'center',
      minHeight: '100vh',
      background: 'var(--color-surface-panel)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
    }}>
      {/* Brand header */}
      <div style={{ marginBottom: '1.5rem', textAlign: 'center' }}>
        <div style={{
          fontSize: '1.25rem',
          fontWeight: 700,
          color: 'var(--color-text-primary)',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          letterSpacing: '-0.025em',
        }}>
          WebSocket Gateway
        </div>
      </div>

      {/* Card */}
      <div style={{
        background: 'var(--color-surface)',
        border: '1px solid var(--color-border)',
        borderRadius: '12px',
        padding: '2rem',
        maxWidth: '400px',
        width: '100%',
        boxShadow: '0 1px 3px rgba(0,0,0,0.1), 0 1px 2px rgba(0,0,0,0.06)',
      }}>
        <h2 style={{
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fontWeight: 600,
          marginTop: 0,
          marginBottom: '1.5rem',
        }}>Create Account</h2>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="Email address"
            disabled={isLoading}
            style={inputStyle}
          />

          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            placeholder="Password"
            disabled={isLoading}
            style={inputStyle}
          />

          <input
            type="password"
            value={confirmPassword}
            onChange={e => setConfirmPassword(e.target.value)}
            placeholder="Confirm password"
            disabled={isLoading}
            style={inputStyle}
          />

          {displayedError !== null && (
            <p style={{ color: 'var(--color-danger-fg)', fontSize: '0.875rem', margin: 0 }}>{displayedError}</p>
          )}

          <button
            type="submit"
            disabled={isLoading}
            style={{
              background: 'var(--color-primary)',
              color: 'var(--color-text-inverse)',
              padding: '0.5rem 1rem',
              borderRadius: '4px',
              border: 'none',
              width: '100%',
              fontFamily: 'system-ui, -apple-system, sans-serif',
              fontSize: '0.875rem',
              cursor: isLoading ? 'not-allowed' : 'pointer',
              opacity: isLoading ? 0.7 : 1,
            }}
          >
            {isLoading ? 'Creating account...' : 'Create Account'}
          </button>
        </form>

        <div style={{ textAlign: 'center', marginTop: '1rem' }}>
          <button
            type="button"
            onClick={onSwitchToLogin}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-info-fg)',
              cursor: 'pointer',
              textDecoration: 'underline',
              fontFamily: 'system-ui, -apple-system, sans-serif',
              fontSize: '0.875rem',
            }}
          >
            Already have an account?
          </button>
        </div>
      </div>
    </div>
  );
}
