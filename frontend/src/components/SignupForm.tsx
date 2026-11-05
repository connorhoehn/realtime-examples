// frontend/src/components/SignupForm.tsx
import { useState, type FormEvent } from 'react';
import {
  Card,
  CardHeader,
  Stack,
  FormField,
  Input,
  Button,
  InlineAlert,
} from '@connorhoehn/ui-components/shared';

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

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLocalError(null);
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match');
      return;
    }
    onSignUp(email, password);
  }

  const displayedError = localError ?? error;

  return (
    <div className="min-h-screen flex flex-col justify-center items-center bg-[var(--color-surface-panel)] font-sans">
      <div className="mb-6 text-center text-xl font-bold tracking-tight text-[var(--color-text-primary)]">
        WebSocket Gateway
      </div>

      <Card className="max-w-[400px] w-full" data-testid="signup-form-card">
        <CardHeader title="Create Account" />

        <form onSubmit={handleSubmit} data-testid="signup-form">
          <Stack gap="md">
            <FormField label="Email address">
              {wiring => (
                <Input
                  {...wiring}
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="Email address"
                  disabled={isLoading}
                  data-testid="signup-email-input"
                />
              )}
            </FormField>

            <FormField label="Password">
              {wiring => (
                <Input
                  {...wiring}
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="Password"
                  disabled={isLoading}
                  data-testid="signup-password-input"
                />
              )}
            </FormField>

            <FormField label="Confirm password">
              {wiring => (
                <Input
                  {...wiring}
                  type="password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  disabled={isLoading}
                  data-testid="signup-confirm-password-input"
                />
              )}
            </FormField>

            {displayedError !== null && (
              <InlineAlert tone="error" data-testid="signup-error">{displayedError}</InlineAlert>
            )}

            <Button type="submit" variant="primary" fullWidth disabled={isLoading} data-testid="signup-submit">
              {isLoading ? 'Creating account...' : 'Create Account'}
            </Button>
          </Stack>
        </form>

        <div className="text-center mt-4">
          <Button
            type="button"
            variant="link"
            onClick={onSwitchToLogin}
            data-testid="signup-switch-to-login"
          >
            Already have an account?
          </Button>
        </div>
      </Card>
    </div>
  );
}
