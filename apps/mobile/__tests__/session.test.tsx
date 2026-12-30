import type { PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { SessionProvider, useSession } from '@/lib/session';
import { getItem, setItem } from '@/lib/storage';

jest.mock('@/lib/storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(async () => {}),
}));

const mockGetItem = getItem as jest.MockedFunction<typeof getItem>;
const mockSetItem = setItem as jest.MockedFunction<typeof setItem>;
const fetchMock = jest.fn();

const user = { id: 'u1', email: 'ann@mobilebank.dev', displayName: 'Ann', createdAt: '2026-01-01' };

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const wrapper = ({ children }: PropsWithChildren) => <SessionProvider>{children}</SessionProvider>;

async function renderSession() {
  const hook = await renderHook(() => useSession(), { wrapper });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook.result;
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
  mockGetItem.mockResolvedValue(null);
});

it('AUTH-4: signing in keeps the returned token and user and saves the token', async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { token: 'jwt-1', user }));
  const session = await renderSession();
  await act(() => session.current.signIn('ann@mobilebank.dev', 'Passw0rd'));
  expect(session.current.token).toBe('jwt-1');
  expect(session.current.user).toEqual(user);
  expect(mockSetItem).toHaveBeenCalledWith('mobilebank.token', 'jwt-1');
});

it('AUTH-9: restores a saved session by asking /me for the user', async () => {
  mockGetItem.mockResolvedValue('saved-jwt');
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { user }));
  const session = await renderSession();
  expect(session.current.token).toBe('saved-jwt');
  expect(session.current.user).toEqual(user);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toMatch(/\/me$/);
  expect(init.headers.Authorization).toBe('Bearer saved-jwt');
});

it('AUTH-8: drops a saved token that the API rejects with 401', async () => {
  mockGetItem.mockResolvedValue('stale-jwt');
  fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Session expired' } }));
  const session = await renderSession();
  expect(session.current.token).toBeNull();
  expect(session.current.user).toBeNull();
  expect(mockSetItem).toHaveBeenCalledWith('mobilebank.token', null);
});

it('keeps a saved token when the API cannot be reached', async () => {
  mockGetItem.mockResolvedValue('saved-jwt');
  fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
  const session = await renderSession();
  expect(session.current.token).toBe('saved-jwt');
  expect(mockSetItem).not.toHaveBeenCalled();
});

it('SET-5: a new token from a password change replaces the saved one', async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { token: 'jwt-1', user }));
  const session = await renderSession();
  await act(() => session.current.signIn('ann@mobilebank.dev', 'Passw0rd'));
  await act(() => session.current.updateSession({ token: 'jwt-2', user }));
  expect(session.current.token).toBe('jwt-2');
  expect(mockSetItem).toHaveBeenLastCalledWith('mobilebank.token', 'jwt-2');
});

it('signing out clears the token, the user and the saved token', async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { token: 'jwt-1', user }));
  const session = await renderSession();
  await act(() => session.current.signIn('ann@mobilebank.dev', 'Passw0rd'));
  await act(() => session.current.signOut());
  expect(session.current.token).toBeNull();
  expect(session.current.user).toBeNull();
  expect(mockSetItem).toHaveBeenLastCalledWith('mobilebank.token', null);
});
