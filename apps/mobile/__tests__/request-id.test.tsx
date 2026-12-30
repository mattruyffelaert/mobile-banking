import { fireEvent, render, screen } from '@testing-library/react-native';
import { renderRouter, testRouter } from 'expo-router/testing-library';
import { api, ApiError } from '@/lib/api';
import { Message } from '@/components/ui';
import SignIn from '@/app/sign-in';
import Register from '@/app/register';
import Home from '@/app/(app)/index';
import MoveMoney from '@/app/(app)/move';
import Settings from '@/app/(app)/settings';

jest.mock('@/lib/session', () => {
  const { api: real } = jest.requireActual('@/lib/api');
  // One object, like the app's memoized session value: a new signOut per render would
  // make the Accounts screen refetch in a loop.
  const session = {
    token: 'tok-123',
    user: { id: 'u1', email: 'ann@mobilebank.dev', displayName: 'Ann', createdAt: '2026-01-01' },
    signIn: (email: string, password: string) => real.login(email, password).then(() => undefined),
    register: (email: string, password: string, name?: string) => real.register(email, password, name).then(() => undefined),
    updateSession: jest.fn(),
    signOut: jest.fn(),
  };
  return { useSession: () => session };
});

const fetchMock = jest.fn();
const REQ_ID = '3f2c9a1e-7b4d-4c8e-9a51-0d6e2b7f4c10';

function errorResponse(status: number, body: unknown, requestId: string | null = REQ_ID) {
  return {
    ok: false,
    status,
    json: async () => body,
    headers: { get: (name: string) => (name.toLowerCase() === 'x-request-id' ? requestId : null) },
  } as unknown as Response;
}
const rateLimited = () =>
  errorResponse(429, { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in 42 seconds.' } });
const serverError = () => errorResponse(500, { error: { code: 'INTERNAL', message: 'Something went wrong' } });

async function fillAndPress(button: string) {
  for (const input of screen.getAllByDisplayValue('')) await fireEvent.changeText(input, 'ann@mobilebank.dev');
  await fireEvent.press(screen.getByTestId(button));
}

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

describe('Request ID on error screens (specs/features/004-observability.md)', () => {
  it('OBS-38: ApiError carries a well-formed X-Request-Id from the error response', async () => {
    fetchMock.mockResolvedValueOnce(serverError());
    const err = await api.accounts('tok').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, code: 'INTERNAL', requestId: REQ_ID });
  });

  it.each([
    ['a malformed header', errorResponse(500, {}, 'bad id <script>')],
    ['a header longer than 64 characters', errorResponse(500, {}, 'a'.repeat(65))],
    ['no header', errorResponse(500, {}, null)],
    ['a response without headers', { ok: false, status: 502, json: async () => ({}) } as Response],
  ])('OBS-38: no reference for %s', async (_label, response) => {
    fetchMock.mockResolvedValueOnce(response);
    const err = await api.accounts('tok').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.requestId).toBeUndefined();
  });

  it('OBS-38: network errors have no reference', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    const err = await api.accounts('tok').catch((e) => e);
    expect(err).toMatchObject({ code: 'NETWORK', requestId: undefined });
  });

  it('OBS-38: Message shows a selectable reference only for API errors that have one', async () => {
    const { rerender } = await render(<Message error={new ApiError(500, 'INTERNAL', 'Something went wrong', REQ_ID)} />);
    expect(screen.getByText('Something went wrong')).toBeOnTheScreen();
    const ref = screen.getByTestId('error-reference');
    expect(ref).toHaveTextContent(`Reference: ${REQ_ID}`);
    expect(ref.props.selectable).toBe(true);
    for (const error of ['Enter your email and password', new Error('New passwords do not match'), new ApiError(0, 'NETWORK', 'offline')]) {
      await rerender(<Message error={error} />);
      expect(screen.queryByTestId('error-reference')).toBeNull();
    }
    await rerender(<Message success="Saved" />);
    expect(screen.queryByTestId('error-reference')).toBeNull();
  });

  it('OBS-38: Sign in shows the reference under a 429, but not for its own form check', async () => {
    await render(<SignIn />);
    await fireEvent.press(screen.getByTestId('sign-in'));
    expect(screen.getByText('Enter your email and password')).toBeOnTheScreen();
    expect(screen.queryByTestId('error-reference')).toBeNull();

    fetchMock.mockResolvedValueOnce(rateLimited());
    await fillAndPress('sign-in');
    expect(await screen.findByText('Too many attempts. Try again in 42 seconds.')).toBeOnTheScreen();
    expect(screen.getByTestId('error-reference')).toHaveTextContent(`Reference: ${REQ_ID}`);
  });

  it('OBS-38: Register shows the reference under an API error', async () => {
    await render(<Register />);
    fetchMock.mockResolvedValueOnce(rateLimited());
    await fillAndPress('register');
    expect(await screen.findByText('Too many attempts. Try again in 42 seconds.')).toBeOnTheScreen();
    expect(screen.getByTestId('error-reference')).toHaveTextContent(`Reference: ${REQ_ID}`);
  });

  it('OBS-38: Accounts shows the reference when loading fails', async () => {
    fetchMock.mockResolvedValue(serverError());
    await renderRouter({ index: Home });
    expect(await screen.findByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.getByTestId('error-reference')).toHaveTextContent(`Reference: ${REQ_ID}`);
  });

  it('OBS-38: Move money shows the reference under an API error', async () => {
    await renderRouter({ index: () => null, move: MoveMoney });
    await testRouter.push('/move?accountId=acc-1&mode=withdraw');
    fetchMock.mockResolvedValueOnce(errorResponse(422, { error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' } }));
    await fireEvent.changeText(screen.getByTestId('amount'), '5.00');
    await fireEvent.press(screen.getByTestId('submit-move'));
    expect(await screen.findByText('Insufficient funds')).toBeOnTheScreen();
    expect(screen.getByTestId('error-reference')).toHaveTextContent(`Reference: ${REQ_ID}`);
  });

  it('OBS-38: Settings shows no reference on success and shows it under an API error', async () => {
    await render(<Settings />);
    fetchMock.mockResolvedValueOnce({
      ...errorResponse(200, { user: { id: 'u1', email: 'ann@mobilebank.dev', displayName: 'Ann B', createdAt: '2026-01-01' } }),
      ok: true,
    });
    await fireEvent.press(screen.getByText('Save name'));
    expect(await screen.findByText('Name updated')).toBeOnTheScreen();
    expect(screen.queryByTestId('error-reference')).toBeNull();

    fetchMock.mockResolvedValueOnce(errorResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' } }));
    const [newEmail, emailPw] = screen.getAllByDisplayValue('');
    await fireEvent.changeText(newEmail, 'new@mobilebank.dev');
    await fireEvent.changeText(emailPw, 'Wrong1234');
    await fireEvent.press(screen.getByText('Change email'));
    expect(await screen.findByText('Email or password is incorrect')).toBeOnTheScreen();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ newEmail: 'new@mobilebank.dev', currentPassword: 'Wrong1234' });
    expect(screen.getByTestId('error-reference')).toHaveTextContent(`Reference: ${REQ_ID}`);
  });
});
