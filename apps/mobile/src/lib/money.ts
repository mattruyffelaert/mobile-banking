// Money stays in integer cents end to end; strings are parsed without floats.

const MAX_CENTS = 1_000_000; // TXN-4
const MAX_ERROR = 'Maximum per transaction is $10,000.00';

export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** "12.3" -> 1230. Returns an error message instead of a number when invalid. */
export function parseDollars(input: string): { cents: number } | { error: string } {
  const s = input.trim().replace(/^\$/, '').replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return { error: 'Enter an amount like 25 or 25.50' };
  const dollars = m[1].replace(/^0+(?=\d)/, '');
  // Six or more dollar digits is at least $100,000, so it is over the limit without converting
  // a string that could be too long for Number() to hold exactly.
  if (dollars.length > 5) return { error: MAX_ERROR };
  const cents = Number(dollars) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (cents < 1) return { error: 'Amount must be at least $0.01' };
  if (cents > MAX_CENTS) return { error: MAX_ERROR };
  return { cents };
}

export function newIdempotencyKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
