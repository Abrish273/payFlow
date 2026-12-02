export type SimulationOutcome =
  | { readonly action: 'DEFER' }
  | { readonly action: 'SUCCEED' }
  | {
      readonly action: 'FAIL';
      readonly failureCode: string;
      readonly failureMessage: string;
    };

/**
 * Deterministic local payment processor simulation.
 * - References starting with "DEFER_" remain in CREATED state (for cancellation testing).
 * - References starting with "FAIL_" deterministically fail after PROCESSING.
 * - All other valid references deterministically succeed.
 */
export function simulatePaymentProcessing(reference: string): SimulationOutcome {
  const normalized = reference.toUpperCase();
  if (normalized.startsWith('DEFER_')) {
    return { action: 'DEFER' };
  }
  if (normalized.startsWith('FAIL_')) {
    return {
      action: 'FAIL',
      failureCode: 'SIMULATED_DECLINE',
      failureMessage: 'Payment declined by deterministic local simulator'
    };
  }
  return { action: 'SUCCEED' };
}
