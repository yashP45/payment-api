import { InvalidStateTransitionError } from '../../common/errors';

/**
 * Payment lifecycle states.
 *
 * Allowed transitions:
 *   PENDING    -> PROCESSING        (worker picks up job)
 *   PROCESSING -> SUCCESS           (gateway returned success or webhook said so)
 *   PROCESSING -> FAILED            (max retries exhausted or webhook said so)
 *   PENDING    -> SUCCESS           (early webhook before worker started)
 *   PENDING    -> FAILED            (early webhook before worker started)
 *
 * Terminal states (SUCCESS, FAILED) are final - no further transitions allowed.
 * This is enforced at three layers:
 *   1. Pure code (this module) for unit testability.
 *   2. Repository CAS (`UPDATE ... WHERE status = ?`) for atomic safety.
 *   3. Service layer for friendly error messages.
 */
export type PaymentStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';

const ALLOWED_TRANSITIONS: Record<PaymentStatus, ReadonlySet<PaymentStatus>> = {
  PENDING: new Set(['PROCESSING', 'SUCCESS', 'FAILED']),
  PROCESSING: new Set(['SUCCESS', 'FAILED']),
  SUCCESS: new Set(),
  FAILED: new Set(),
};

export const TERMINAL_STATES: ReadonlySet<PaymentStatus> = new Set(['SUCCESS', 'FAILED']);

export function isTerminal(status: PaymentStatus): boolean {
  return TERMINAL_STATES.has(status);
}

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(
      `Invalid payment state transition: ${from} -> ${to}`,
      { from, to },
    );
  }
}
