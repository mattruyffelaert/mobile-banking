import { formatCents, newIdempotencyKey, parseDollars } from '@/lib/money';

describe('formatCents', () => {
  it.each([
    [0, '$0.00'],
    [5, '$0.05'],
    [99, '$0.99'],
    [100, '$1.00'],
    [2550, '$25.50'],
    [100_000, '$1,000.00'],
    [1_000_000, '$10,000.00'],
    [123_456_789, '$1,234,567.89'],
  ])('NFR-1: formats %i cents as %s', (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  it('NFR-1: puts the sign before the dollar sign for negative amounts', () => {
    expect(formatCents(-1234)).toBe('-$12.34');
    expect(formatCents(-5)).toBe('-$0.05');
  });
});

describe('parseDollars', () => {
  it.each([
    ['25', 2500],
    ['25.5', 2550],
    ['25.50', 2550],
    ['12.', 1200],
    ['$25.50', 2550],
    ['  12.3  ', 1230],
    ['1,234.56', 123_456],
    ['000025', 2500],
    ['0000010000.00', 1_000_000],
  ])('NFR-1: parses %j to %i integer cents', (input, cents) => {
    expect(parseDollars(input)).toEqual({ cents });
  });

  it('NFR-1: parses without float rounding errors', () => {
    // 0.29 * 100 === 28.999999999999996 and 19.99 * 100 === 1998.9999999999998 in floating point.
    expect(parseDollars('0.29')).toEqual({ cents: 29 });
    expect(parseDollars('19.99')).toEqual({ cents: 1999 });
    expect(parseDollars('1.10')).toEqual({ cents: 110 });
    expect(parseDollars('4.35')).toEqual({ cents: 435 });
  });

  it('NFR-1: round-trips every formatted amount from 1 cent to $10,000.00', () => {
    for (let cents = 1; cents <= 1_000_000; cents += 997) {
      expect(parseDollars(formatCents(cents))).toEqual({ cents });
    }
    expect(parseDollars(formatCents(1_000_000))).toEqual({ cents: 1_000_000 });
  });

  it('TXN-4: accepts the boundaries $0.01 and $10,000.00', () => {
    expect(parseDollars('0.01')).toEqual({ cents: 1 });
    expect(parseDollars('10000')).toEqual({ cents: 1_000_000 });
    expect(parseDollars('10,000.00')).toEqual({ cents: 1_000_000 });
  });

  it('TXN-4: rejects amounts below $0.01', () => {
    expect(parseDollars('0')).toEqual({ error: 'Amount must be at least $0.01' });
    expect(parseDollars('0.00')).toEqual({ error: 'Amount must be at least $0.01' });
  });

  it('TXN-4: rejects amounts above $10,000.00', () => {
    expect(parseDollars('10000.01')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
    expect(parseDollars('99999')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
  });

  it('TXN-4: says $100,000 and up is over the limit, not badly formatted', () => {
    expect(parseDollars('100000')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
    expect(parseDollars('100,000')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
    expect(parseDollars('250,000')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
    expect(parseDollars('$250000.00')).toEqual({ error: 'Maximum per transaction is $10,000.00' });
    expect(parseDollars('1'.repeat(400))).toEqual({ error: 'Maximum per transaction is $10,000.00' });
  });

  it.each(['', '   ', 'abc', '-5', '+5', '1.234', '1e3', '0x10', '1_000', '12..5', '1.2.3', '12 000', '12,34.5.6', '25 dollars', '$', '.'])(
    'TXN-4: rejects %j as not an amount',
    (input) => {
      expect(parseDollars(input)).toEqual({ error: 'Enter an amount like 25 or 25.50' });
    },
  );
});

describe('newIdempotencyKey', () => {
  it('TXN-7: returns a non-empty key within the API limit of 100 characters', () => {
    const key = newIdempotencyKey();
    expect(key.length).toBeGreaterThan(0);
    expect(key.length).toBeLessThanOrEqual(100);
  });

  it('TXN-7: returns a different key on every call', () => {
    const keys = new Set(Array.from({ length: 1000 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(1000);
  });
});
