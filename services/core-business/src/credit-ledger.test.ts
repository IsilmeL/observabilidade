import { describe, expect, it } from 'vitest';
import { CreditLedger, INITIAL_BALANCE } from './credit-ledger.js';

describe('CreditLedger', () => {
  it('starts with the initial balance, 1000 by default', () => {
    expect(INITIAL_BALANCE).toBe(1000);
    expect(new CreditLedger().balance).toBe(1000);
    expect(new CreditLedger(120).balance).toBe(120);
  });

  it('lets a job start only while the balance is at least the minimum', () => {
    const ledger = new CreditLedger(50);
    expect(ledger.canStart(50)).toBe(true);
    expect(ledger.canStart(51)).toBe(false);
  });

  it('charges the cost and returns what it took', () => {
    const ledger = new CreditLedger(100);
    expect(ledger.charge(30)).toBe(30);
    expect(ledger.balance).toBe(70);
    expect(ledger.charge(0)).toBe(0);
    expect(ledger.balance).toBe(70);
  });

  it('never takes more than the balance: the charge is clamped', () => {
    const ledger = new CreditLedger(50);
    expect(ledger.charge(85)).toBe(50);
    expect(ledger.balance).toBe(0);
    expect(ledger.charge(10)).toBe(0);
    expect(ledger.balance).toBe(0);
  });

  it('keeps the check-then-act gap: two jobs that passed the check are both charged, clamped (TD-03)', () => {
    const ledger = new CreditLedger(60);
    // Both jobs pass validation before either is settled, as concurrent requests do.
    expect(ledger.canStart(50)).toBe(true);
    expect(ledger.canStart(50)).toBe(true);
    expect(ledger.charge(40)).toBe(40);
    expect(ledger.charge(40)).toBe(20);
    expect(ledger.balance).toBe(0);
  });

  it('reset restores the initial balance and returns it', () => {
    const ledger = new CreditLedger(300);
    ledger.charge(250);
    expect(ledger.reset()).toBe(300);
    expect(ledger.balance).toBe(300);
  });

  it('instances are independent', () => {
    const a = new CreditLedger();
    const b = new CreditLedger();
    a.charge(100);
    expect(a.balance).toBe(900);
    expect(b.balance).toBe(1000);
  });
});
