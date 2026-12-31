import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadContract } from './contract.js';
import { api, auth, registerUser } from './helpers.js';

// Every response in every test is checked against specs/api/openapi.yaml (test/setup.ts).
// These tests produce the responses the feature tests don't, so their statuses are checked too.
describe('API contract (specs/api/openapi.yaml)', () => {
  const { operations } = loadContract();

  it('AUTH-7: every protected route in openapi.yaml returns 401 UNAUTHORIZED without a token', async () => {
    const secured = operations.filter((op) => op.secured);
    expect(secured.length).toBeGreaterThan(5);
    for (const op of secured) {
      const path = op.template.replace(/\{[^}]+\}/g, randomUUID());
      const res = await api()[op.method as 'get'](path).send(op.method === 'get' ? undefined : {});
      expect(res.status, `${op.method.toUpperCase()} ${op.template}`).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('AUTH-4: login with a malformed body returns 400 VALIDATION_ERROR', async () => {
    const res = await api().post('/auth/login').send({ email: 'not-an-email', password: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('SET-2: a new email that is not an email returns 400 VALIDATION_ERROR', async () => {
    const u = await registerUser();
    const res = await api().patch('/me/email').set(auth(u.token)).send({ newEmail: 'nope', currentPassword: u.password });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('NFR-4: an unknown route returns 404 NOT_FOUND in the error shape', async () => {
    const res = await api().get('/no-such-route');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('Contract checker', () => {
  const spec = `
openapi: 3.1.0
info: { title: t, version: '1' }
paths:
  /things/{id}:
    get:
      responses:
        '200':
          description: ok
          headers: { X-Documented: { schema: { type: string } } }
          content:
            application/json:
              schema:
                type: object
                additionalProperties: false
                required: [id]
                properties: { id: { type: string, format: uuid } }
`;
  const { check } = loadContract(spec);
  const id = randomUUID();

  it('accepts a response that matches', () => {
    expect(check('GET', `/things/${id}?x=1`, 200, { 'content-type': 'application/json', 'x-documented': 'y' }, { id })).toEqual([]);
  });

  it('leaves out paths served from their own servers, such as the metrics port', () => {
    const { check: checkOther } = loadContract(`
openapi: 3.1.0
info: { title: t, version: '1' }
paths:
  /metrics:
    servers: [{ url: 'http://localhost:9464' }]
    get: { responses: { '200': { description: ok } } }
components:
  responses:
    Error:
      description: error
      content: { application/json: { schema: { type: object, required: [error] } } }
`);
    expect(checkOther('GET', '/metrics', 200, {}, 'x')).toEqual(['GET /metrics → 200: route is not in openapi.yaml']);
    expect(checkOther('GET', '/metrics', 404, {}, { error: { code: 'NOT_FOUND', message: 'nope' } })).toEqual([]);
  });

  it('matches paths the way Express routes them: any case, optional trailing slash', () => {
    expect(check('GET', `/THINGS/${id}/`, 200, {}, { id })).toEqual([]);
    expect(check('GET', `/things/${id}/extra`, 200, {}, { id })).toEqual([`GET /things/${id}/extra → 200: route is not in openapi.yaml`]);
  });

  it('flags undocumented routes, statuses, headers and fields, and schema mismatches', () => {
    expect(check('POST', `/things/${id}`, 200, {}, {})).toEqual([`POST /things/${id} → 200: route is not in openapi.yaml`]);
    expect(check('GET', `/things/${id}`, 418, {}, {})).toEqual(['GET /things/{id} → 418: status 418 is not documented for GET /things/{id}']);
    expect(check('GET', `/things/${id}`, 200, { 'x-secret': '1' }, { id })).toEqual(['GET /things/{id} → 200: header x-secret is not documented']);
    expect(check('GET', `/things/${id}`, 200, {}, { id, extra: 1 })).toEqual(['GET /things/{id} → 200: body must NOT have additional properties (extra)']);
    expect(check('GET', `/things/${id}`, 200, {}, { id: 'not-a-uuid' })).toEqual(['GET /things/{id} → 200: body/id must match format "uuid"']);
  });
});
