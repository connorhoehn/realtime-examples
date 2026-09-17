// Formatting a cost the server already worked out.
//
// The thresholds have to match `formatUsd` (which formats a client-derived
// CostBreakdown), or the same run reads differently depending on which page
// you are on and whether the server's figure was available.

import { describe, it, expect } from 'vitest';
import { formatCostUsd } from '../llmPricing';

describe('formatCostUsd', () => {
  it('shows cents to two places', () => {
    expect(formatCostUsd(1.239)).toBe('$1.24');
    expect(formatCostUsd(0.01)).toBe('$0.01');
  });

  it('shows sub-cent amounts to four, so a tenth of a cent is not "$0.00"', () => {
    expect(formatCostUsd(0.0012)).toBe('$0.0012');
  });

  it('treats no cost as no cost, not as zero dollars', () => {
    // A run with no LLM step did not cost $0.00 — it has no cost to report.
    expect(formatCostUsd(0)).toBe('—');
  });

  it('is not fooled by a negative or non-finite figure', () => {
    expect(formatCostUsd(-1)).toBe('—');
    expect(formatCostUsd(Number.NaN)).toBe('—');
    expect(formatCostUsd(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('agrees with formatUsd at the cent boundary', () => {
    expect(formatCostUsd(0.0099)).toBe('$0.0099');
    expect(formatCostUsd(0.0100)).toBe('$0.01');
  });
});
