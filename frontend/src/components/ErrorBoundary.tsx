// frontend/src/components/ErrorBoundary.tsx
//
// Reusable React error boundary that catches render errors in children,
// logs them, and displays a user-friendly fallback UI with a retry button.

import { Component } from 'react';
import { Button, EmptyState } from '@connorhoehn/ui-components/shared';
import type { ReactNode, ErrorInfo } from 'react';

export function isModuleLoadError(error: Error | null): boolean {
  return !!error && /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk .+ failed|error loading dynamically imported module/i.test(error.message);
}

/** A render retry cannot reunite two already-loaded React module instances. */
export function needsPageReload(error: Error | null): boolean {
  return isModuleLoadError(error) || !!error && /Invalid hook call|Cannot read properties of null \(reading ['"]use[A-Z]\w*['"]\)/i.test(error.message);
}

interface ErrorBoundaryProps {
  /** Identifier for which boundary caught the error (logged to console). */
  name: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary:${this.props.name}]`, error, info.componentStack);
  }

  handleRetry = () => {
    // React.lazy retains rejected imports. Resetting the boundary cannot
    // replace an old chunk URL after a deployment or local library rebuild.
    if (needsPageReload(this.state.error)) {
      globalThis.location.reload();
      return;
    }
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <EmptyState
          title={needsPageReload(this.state.error) ? 'This page needs a refresh' : 'Something went wrong'}
          body={needsPageReload(this.state.error)
            ? 'The app was updated or part of this page could not be loaded. Reload to try again.'
            : this.state.error?.message ?? 'An unexpected error occurred.'}
          action={<Button onClick={this.handleRetry}>{needsPageReload(this.state.error) ? 'Reload page' : 'Retry'}</Button>}
        />
      );
    }

    return this.props.children;
  }
}
