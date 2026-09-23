// A navigate that does not require a <Router>.
//
// Components that live both inside the app (routed) and in a test or an
// embed (not routed) cannot call `useNavigate()` — it throws outside a
// Router. This reads the router's navigation context directly, which is
// simply absent when there is no Router, and falls back to a full page load.
//
// Every path it is handed is an in-app route, so it carries the tab's `?as=`
// dev identity onto it (`carryDevIdentity`), like every other link builder.
import { useCallback, useContext } from 'react';
import { UNSAFE_NavigationContext } from 'react-router';
import { useCarryDevIdentity } from '../utils/devIdentityLink';

export function useNavigateOptional(): (to: string) => void {
  const nav = useContext(UNSAFE_NavigationContext) as { navigator?: { push: (to: string) => void } } | null;
  const withIdentity = useCarryDevIdentity();
  return useCallback(
    (to: string) => {
      const target = withIdentity(to);
      if (nav?.navigator) nav.navigator.push(target);
      else if (typeof window !== 'undefined') window.location.assign(target);
    },
    [nav, withIdentity],
  );
}

export default useNavigateOptional;
