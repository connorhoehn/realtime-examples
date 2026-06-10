// frontend/src/components/shared/ToastProvider.tsx
//
// Re-export of the @connorhoehn/ui-components toast composite (hub#1495).
// The hand-rolled implementation that used to live here (and its Toast.tsx
// sibling) was upstreamed into ui-components with an identical API and
// visual contract: fixed top-right stack (top-16 / right-4), 8px gap,
// slide-in / fade-out animations, per-type auto-dismiss durations, manual
// dismiss x, and an optional action button. This file stays as a path shim
// so the ~20 app-wide consumers keep their import path while sharing the
// single ui-components <ToastProvider> context mounted in App.tsx.

export { ToastProvider, useToast } from '@connorhoehn/ui-components';
export type {
  ToastOptions,
  ToastContextValue,
  ToastType,
} from '@connorhoehn/ui-components';
