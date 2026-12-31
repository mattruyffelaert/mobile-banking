import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderRouter, testRouter } from 'expo-router/testing-library';
import MoveMoney from '@/app/(app)/move';

jest.mock('@/lib/session', () => ({
  useSession: () => ({ token: 'tok-123', user: null }),
}));

const fetchMock = jest.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const okBody = (balanceCents: number, amountCents: number) => ({
  account: { id: 'acc-1', number: '1234567890', maskedNumber: '••••7890', type: 'CHECKING', balanceCents },
  transaction: {
    id: 't1',
    type: 'DEPOSIT',
    amountCents,
    balanceAfterCents: balanceCents,
    description: null,
    createdAt: '2026-01-01T00:00:00Z',
  },
});

function sentRequests() {
  return fetchMock.mock.calls.map(([url, init]: [string, RequestInit]) => ({
    url,
    key: (init.headers as Record<string, string>)['Idempotency-Key'],
    body: JSON.parse(init.body as string),
  }));
}

async function renderMove(mode: 'deposit' | 'withdraw' = 'deposit') {
  // Start on index so the screen's router.back() after a success has somewhere to go.
  await renderRouter({ index: () => null, move: MoveMoney });
  await testRouter.push(`/move?accountId=acc-1&mode=${mode}`);
}

async function submit(amount: string) {
  await fireEvent.changeText(screen.getByTestId('amount'), amount);
  await fireEvent.press(screen.getByTestId('submit-move'));
}

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

describe('Move Money amount validation', () => {
  it('TXN-4: blocks an amount over $10,000.00 without calling the API', async () => {
    await renderMove();
    await submit('10000.01');
    expect(screen.getByText('Maximum per transaction is $10,000.00')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('TXN-4: tells the user $100,000 is over the limit', async () => {
    await renderMove();
    await submit('100000');
    expect(screen.getByText('Maximum per transaction is $10,000.00')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('TXN-4: blocks a zero amount without calling the API', async () => {
    await renderMove();
    await submit('0');
    expect(screen.getByText('Amount must be at least $0.01')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('TXN-4: blocks text that is not an amount without calling the API', async () => {
    await renderMove();
    await submit('12.345');
    expect(screen.getByText('Enter an amount like 25 or 25.50')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('TXN-4: sends $10,000.00 as 1,000,000 integer cents', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, okBody(1_000_000, 1_000_000)));
    await renderMove();
    await submit('10,000.00');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentRequests()[0].body).toEqual({ amountCents: 1_000_000 });
  });
});

describe('Move Money requests', () => {
  it('TXN-2: a deposit posts to the deposit route, shows the new balance, then goes back', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, okBody(12_550, 2550)));
    await renderMove('deposit');
    await submit('25.50');
    expect(await screen.findByText('Deposited $25.50. New balance $125.50')).toBeOnTheScreen();
    expect(sentRequests()[0].url).toMatch(/\/accounts\/acc-1\/deposit$/);

    // renderRouter installs fake timers; the screen navigates back 900 ms after a success.
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen).toHavePathname('/');
  });

  it('TXN-3: shows the API message when the balance is too low', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(422, { error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' } }),
    );
    await renderMove('withdraw');
    await submit('50');
    expect(await screen.findByText('Insufficient funds')).toBeOnTheScreen();
    expect(sentRequests()[0].url).toMatch(/\/accounts\/acc-1\/withdraw$/);
  });

  it('TXN-7: a retry after a network failure reuses the same Idempotency-Key', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, okBody(5000, 5000)));
    await renderMove();
    await submit('50');
    await screen.findByText(/Can't reach the server/);
    await fireEvent.press(screen.getByTestId('submit-move'));
    await screen.findByText(/Deposited \$50\.00/);

    const [first, retry] = sentRequests();
    expect(first.key).toBeTruthy();
    expect(retry.key).toBe(first.key);
  });

  it('TXN-7: the next transaction after a success gets a new Idempotency-Key', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, okBody(5000, 5000)));
    await renderMove();
    await submit('50');
    await screen.findByText(/Deposited \$50\.00/);
    await submit('50');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [first, second] = sentRequests();
    expect(second.key).not.toBe(first.key);
  });
});
