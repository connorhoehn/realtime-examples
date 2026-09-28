// frontend/src/hooks/useCompactCallDock.ts
//
// Whether the in-call dock (UI `CallDock`) draws its compact 132 × 74 tiles:
// below a 1440px window (a 1280 × 720 laptop), as the document dock and the
// conversation shelf both do.

import { useEffect, useState } from 'react';

const QUERY = '(max-width: 1439px)';

export function useCompactCallDock(): boolean {
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq) return;
    const on = () => setCompact(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return compact;
}

export default useCompactCallDock;
