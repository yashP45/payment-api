import {
  canTransition,
  isTerminal,
  assertTransition,
  type PaymentStatus,
} from '../src/modules/payment/stateMachine';
import { InvalidStateTransitionError } from '../src/common/errors';

describe('payment state machine', () => {
  const all: PaymentStatus[] = ['PENDING', 'PROCESSING', 'SUCCESS', 'FAILED'];

  describe('canTransition', () => {
    test.each([
      ['PENDING', 'PROCESSING', true],
      ['PENDING', 'SUCCESS', true],
      ['PENDING', 'FAILED', true],
      ['PROCESSING', 'SUCCESS', true],
      ['PROCESSING', 'FAILED', true],
      ['PROCESSING', 'PENDING', false],
      ['PROCESSING', 'PROCESSING', false],
      ['SUCCESS', 'FAILED', false],
      ['SUCCESS', 'PROCESSING', false],
      ['SUCCESS', 'PENDING', false],
      ['FAILED', 'SUCCESS', false],
      ['FAILED', 'PROCESSING', false],
      ['FAILED', 'PENDING', false],
    ])('%s -> %s = %s', (from, to, expected) => {
      expect(canTransition(from as PaymentStatus, to as PaymentStatus)).toBe(expected);
    });
  });

  test('terminal states are SUCCESS and FAILED only', () => {
    expect(isTerminal('SUCCESS')).toBe(true);
    expect(isTerminal('FAILED')).toBe(true);
    expect(isTerminal('PENDING')).toBe(false);
    expect(isTerminal('PROCESSING')).toBe(false);
  });

  test('assertTransition throws InvalidStateTransitionError on invalid moves', () => {
    expect(() => assertTransition('SUCCESS', 'FAILED')).toThrow(InvalidStateTransitionError);
    expect(() => assertTransition('FAILED', 'SUCCESS')).toThrow(InvalidStateTransitionError);
    expect(() => assertTransition('PROCESSING', 'PENDING')).toThrow(InvalidStateTransitionError);
  });

  test('assertTransition is silent on valid moves', () => {
    expect(() => assertTransition('PENDING', 'PROCESSING')).not.toThrow();
    expect(() => assertTransition('PROCESSING', 'SUCCESS')).not.toThrow();
    expect(() => assertTransition('PROCESSING', 'FAILED')).not.toThrow();
  });

  test('every from-state has an explicit allowed-transitions set', () => {
    for (const from of all) {
      for (const to of all) {
        expect(typeof canTransition(from, to)).toBe('boolean');
      }
    }
  });
});
