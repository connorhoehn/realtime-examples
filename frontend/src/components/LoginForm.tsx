// frontend/src/components/LoginForm.tsx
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

export interface LoginFormProps {
  status: 'loading' | 'unauthenticated' | 'authenticated';
  error: string | null;
  onSignIn: (email: string, password: string) => Promise<void>;
  onSwitchToSignup: () => void;
}

export function LoginForm({ status, error, onSignIn, onSwitchToSignup }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const isLoading = status === 'loading';

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    onSignIn(email, password);
  }

  return (
    <div className="min-h-screen flex flex-col justify-center items-center bg-[var(--color-surface-panel)] font-sans">
      <div className="mb-6 text-center text-xl font-bold tracking-tight text-[var(--color-text-primary)]">
        WebSocket Gateway
      </div>

      <Card className="max-w-[400px] w-full" data-testid="login-form-card">
        <CardHeader title="Sign In" />

        <form onSubmit={handleSubmit} data-testid="login-form">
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
                  data-testid="login-email-input"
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
                  data-testid="login-password-input"
                />
              )}
            </FormField>

            {error !== null && (
              <InlineAlert tone="error" data-testid="login-error">{error}</InlineAlert>
            )}

            <Button type="submit" variant="primary" fullWidth disabled={isLoading} data-testid="login-submit">
              {isLoading ? 'Signing in...' : 'Sign In'}
            </Button>
          </Stack>
        </form>

        <div className="text-center mt-4">
          <Button
            type="button"
            variant="link"
            onClick={onSwitchToSignup}
            data-testid="login-switch-to-signup"
          >
            Don't have an account?
          </Button>
        </div>
      </Card>
    </div>
  );
}
