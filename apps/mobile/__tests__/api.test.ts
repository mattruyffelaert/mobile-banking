import { api, ApiError } from '@/lib/api';

const BASE_URL = 'http://localhost:4000';

const fetchMock = jest.fn();

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return {
    url,
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body === undefined ? undefined : JSON.parse(init.body as string),
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(jsonResponse(200, {}));
  globalThis.fetch = fetchMock;
});

describe('auth header', () => {
  it('AUTH-7: sends Authorization: Bearer <token> on protected routes', async () => {
    await api.me('tok-123');
    expect(lastCall().headers.Authorization).toBe('Bearer tok-123');

    await api.accounts('tok-123');
    expect(lastCall().headers.Authorization).toBe('Bearer tok-123');

    await api.moveMoney('tok-123', 'acc-1', 'deposit', 500, 'key-1');
    expect(lastCall().headers.Authorization).toBe('Bearer tok-123');
  });

  it('AUTH-4: login and register send no Authorization header', async () => {
    await api.login('a@b.dev', 'Passw0rd');
    expect(lastCall().headers).not.toHaveProperty('Authorization');

    await api.register('a@b.dev', 'Passw0rd', 'Ann');
    expect(lastCall().headers).not.toHaveProperty('Authorization');
  });

  it('sends JSON with a Content-Type header and no body on GET', async () => {
    await api.accounts('tok');
    expect(lastCall()).toMatchObject({ method: 'GET', body: undefined });
    expect(lastCall().headers['Content-Type']).toBe('application/json');
  });
});

describe('routes and bodies match the OpenAPI contract', () => {
  it('AUTH-1: register posts email, password and displayName', async () => {
    await api.register('a@b.dev', 'Passw0rd', 'Ann');
    expect(lastCall()).toMatchObject({
      url: `${BASE_URL}/auth/register`,
      method: 'POST',
      body: { email: 'a@b.dev', password: 'Passw0rd', displayName: 'Ann' },
    });
  });

  it('AUTH-4: login posts email and password and returns { token, user }', async () => {
    const session = { token: 'jwt', user: { id: 'u1', email: 'a@b.dev', displayName: 'Ann', createdAt: '2026-01-01' } };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, session));
    await expect(api.login('a@b.dev', 'Passw0rd')).resolves.toEqual(session);
    expect(lastCall()).toMatchObject({ url: `${BASE_URL}/auth/login`, method: 'POST', body: { email: 'a@b.dev', password: 'Passw0rd' } });
  });

  it('AUTH-9: me is a GET to /me', async () => {
    await api.me('tok');
    expect(lastCall()).toMatchObject({ url: `${BASE_URL}/me`, method: 'GET' });
  });

  it('SET-1: changeEmail patches /me/email with newEmail and currentPassword', async () => {
    await api.changeEmail('tok', 'new@b.dev', 'Passw0rd');
    expect(lastCall()).toMatchObject({
      url: `${BASE_URL}/me/email`,
      method: 'PATCH',
      body: { newEmail: 'new@b.dev', currentPassword: 'Passw0rd' },
    });
  });

  it('SET-3: changePassword patches /me/password with currentPassword and newPassword', async () => {
    await api.changePassword('tok', 'Old1pass', 'New1pass');
    expect(lastCall()).toMatchObject({
      url: `${BASE_URL}/me/password`,
      method: 'PATCH',
      body: { currentPassword: 'Old1pass', newPassword: 'New1pass' },
    });
  });

  it('SET-6: updateProfile patches /me/profile with displayName', async () => {
    await api.updateProfile('tok', 'Ann');
    expect(lastCall()).toMatchObject({ url: `${BASE_URL}/me/profile`, method: 'PATCH', body: { displayName: 'Ann' } });
  });

  it('TXN-1: accounts is a GET to /accounts', async () => {
    await api.accounts('tok');
    expect(lastCall()).toMatchObject({ url: `${BASE_URL}/accounts`, method: 'GET' });
  });

  it('TXN-8: transactions is a GET to /accounts/:id/transactions', async () => {
    await api.transactions('tok', 'acc-1');
    expect(lastCall()).toMatchObject({ url: `${BASE_URL}/accounts/acc-1/transactions`, method: 'GET' });
  });

  it('TXN-2: a deposit posts integer amountCents to /accounts/:id/deposit', async () => {
    await api.moveMoney('tok', 'acc-1', 'deposit', 2550, 'key-1', 'Paycheck');
    expect(lastCall()).toMatchObject({
      url: `${BASE_URL}/accounts/acc-1/deposit`,
      method: 'POST',
      body: { amountCents: 2550, description: 'Paycheck' },
    });
  });

  it('TXN-3: a withdrawal posts to /accounts/:id/withdraw and leaves out an empty description', async () => {
    await api.moveMoney('tok', 'acc-1', 'withdraw', 100, 'key-1', '');
    const call = lastCall();
    expect(call).toMatchObject({ url: `${BASE_URL}/accounts/acc-1/withdraw`, method: 'POST' });
    expect(call.body).toEqual({ amountCents: 100 });
  });
});

describe('idempotency', () => {
  it('TXN-7: money moves send the Idempotency-Key header', async () => {
    await api.moveMoney('tok', 'acc-1', 'deposit', 500, 'key-abc');
    expect(lastCall().headers['Idempotency-Key']).toBe('key-abc');

    await api.moveMoney('tok', 'acc-1', 'withdraw', 500, 'key-def');
    expect(lastCall().headers['Idempotency-Key']).toBe('key-def');
  });

  it('TXN-7: reads do not send an Idempotency-Key header', async () => {
    await api.accounts('tok');
    expect(lastCall().headers).not.toHaveProperty('Idempotency-Key');
  });
});

describe('errors', () => {
  it('NFR-4: turns { error: { code, message } } into an ApiError with status, code and message', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(422, { error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' } }),
    );
    const err = await api.moveMoney('tok', 'acc-1', 'withdraw', 500, 'k').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' });
  });

  it.each([
    [401, 'INVALID_CREDENTIALS'],
    [401, 'UNAUTHORIZED'],
    [404, 'NOT_FOUND'],
    [409, 'IDEMPOTENCY_CONFLICT'],
    [423, 'ACCOUNT_LOCKED'],
    [400, 'VALIDATION_ERROR'],
  ])('NFR-4: keeps status %i and code %s from the error body', async (status, code) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(status, { error: { code, message: `msg ${code}` } }));
    await expect(api.me('tok')).rejects.toMatchObject({ status, code, message: `msg ${code}` });
  });

  it('NFR-4: falls back to UNKNOWN when the error body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    } as unknown as Response);
    await expect(api.me('tok')).rejects.toMatchObject({ status: 502, code: 'UNKNOWN', message: 'Request failed' });
  });

  it('NFR-4: falls back to UNKNOWN when the error body has no error object', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { message: 'boom' }));
    await expect(api.me('tok')).rejects.toMatchObject({ status: 500, code: 'UNKNOWN', message: 'Request failed' });
  });

  it('reports a network failure as an ApiError with status 0 and code NETWORK', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    const err = await api.accounts('tok').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'NETWORK' });
    expect(err.message).toContain(BASE_URL);
  });
});
