import { createContext, useContext } from 'react';
import type { UseWorkGraphResult } from './contracts';

export const WorkGraphContext = createContext<UseWorkGraphResult | null>(null);

export function useActiveWorkGraph(): UseWorkGraphResult {
  const value = useContext(WorkGraphContext);
  if (!value) throw new Error('useActiveWorkGraph must be used within WorkGraphProvider');
  return value;
}
