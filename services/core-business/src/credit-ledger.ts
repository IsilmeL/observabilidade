/** Credits a new ledger starts with, and the balance a reset restores. */
export const INITIAL_BALANCE = 1000;

/**
 * The credit balance of the portal: the only place that reads or changes it.
 *
 * Checking the balance (canStart) and charging it (charge) are separate calls, with the agent call
 * in between, so concurrent jobs can all pass the check. charge() therefore never takes more than is
 * left. Reserving the cost in canStart and releasing it on failure would close that gap (TD-03).
 */
export class CreditLedger {
  #balance: number;

  constructor(private readonly initialBalance = INITIAL_BALANCE) {
    this.#balance = initialBalance;
  }

  get balance(): number {
    return this.#balance;
  }

  /** Whether a job may start: the balance must be at least `minimum`. */
  canStart(minimum: number): boolean {
    return this.#balance >= minimum;
  }

  /** Takes `cost` credits, clamped to the balance. Returns the credits actually taken. */
  charge(cost: number): number {
    const charged = Math.min(cost, this.#balance);
    this.#balance -= charged;
    return charged;
  }

  /** Restores the initial balance and returns it. */
  reset(): number {
    this.#balance = this.initialBalance;
    return this.#balance;
  }
}
