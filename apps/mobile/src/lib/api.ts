// Thin client for apps/api. Shapes mirror specs/api/openapi.yaml.
const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}
export interface Account {
  id: string;
  number: string;
  maskedNumber: string;
  type: 'CHECKING' | 'SAVINGS';
  balanceCents: number;
}
export interface Transaction {
  id: string;
  type: 'DEPOSIT' | 'WITHDRAWAL';
  amountCents: number;
  balanceAfterCents: number;
  description: string | null;
  createdAt: string;
}

// Same rule as the API's OBS-1 check, so a proxy can't put arbitrary text on screen.
const WELL_FORMED_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** OBS-38: the response's X-Request-Id, shown to the user as a support reference. */
    public requestId?: string,
  ) {
    super(message);
  }
}

function requestIdOf(res: Response): string | undefined {
  const id = res.headers?.get?.('X-Request-Id');
  return id && WELL_FORMED_REQUEST_ID.test(id) ? id : undefined;
}

type Options = { method?: string; body?: unknown; token?: string | null; headers?: Record<string, string> };

async function request<T>(path: string, { method = 'GET', body, token, headers = {} }: Options = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', `Can't reach the server at ${BASE_URL}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Request failed', requestIdOf(res));
  }
  return data as T;
}

type Session = { token: string; user: User };

export const api = {
  register: (email: string, password: string, displayName?: string) =>
    request<Session>('/auth/register', { method: 'POST', body: { email, password, displayName } }),
  login: (email: string, password: string) => request<Session>('/auth/login', { method: 'POST', body: { email, password } }),
  me: (token: string) => request<{ user: User }>('/me', { token }),
  changeEmail: (token: string, newEmail: string, currentPassword: string) =>
    request<{ user: User }>('/me/email', { method: 'PATCH', token, body: { newEmail, currentPassword } }),
  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<Session>('/me/password', { method: 'PATCH', token, body: { currentPassword, newPassword } }),
  updateProfile: (token: string, displayName: string) =>
    request<{ user: User }>('/me/profile', { method: 'PATCH', token, body: { displayName } }),
  accounts: (token: string) => request<{ accounts: Account[] }>('/accounts', { token }),
  transactions: (token: string, accountId: string) =>
    request<{ transactions: Transaction[] }>(`/accounts/${accountId}/transactions`, { token }),
  moveMoney: (
    token: string,
    accountId: string,
    kind: 'deposit' | 'withdraw',
    amountCents: number,
    idempotencyKey: string,
    description?: string,
  ) =>
    request<{ account: Account; transaction: Transaction }>(`/accounts/${accountId}/${kind}`, {
      method: 'POST',
      token,
      body: { amountCents, description: description || undefined },
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
};
