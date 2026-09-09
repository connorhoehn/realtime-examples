// A navigate that does not require a <Router>.
//
// Components that live both inside the app (routed) and in a test or an
// embed (not routed) cannot call `useNavigate()` — it throws outside a
// Router. This reads the router's navigation context directly, which is
// simply absent when there is no Router, and falls back to a full page load.
import { useCallback, useContext } from 'react';
import { UNSAFE_NavigationContext } from 'react-router';

export function useNavigateOptional(): (to: string) => void {
  const nav = useContext(UNSAFE_NavigationContext) as { navigator?: { push: (to: string) => void } } | null;
  return useCallback(
    (to: string) => {
      if (nav?.navigator) nav.navigator.push(to);
      else if (typeof window !== 'undefined') window.location.assign(to);
    },
    [nav],
  );
}

export default useNavigateOptional;
