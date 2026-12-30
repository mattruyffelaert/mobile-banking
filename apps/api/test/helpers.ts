import request from 'supertest';
import { createApp } from '../src/app.js';
import { withContractCheck } from './contract.js';

export const app = withContractCheck(createApp());
export const api = () => request(app);

let counter = 0;
export async function registerUser(overrides: { email?: string; password?: string } = {}) {
  const email = overrides.email ?? `user${++counter}@test.dev`;
  const password = overrides.password ?? 'Passw0rd!';
  const res = await api().post('/auth/register').send({ email, password });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  const token: string = res.body.token;
  const accounts = await api().get('/accounts').set('Authorization', `Bearer ${token}`);
  return { email, password, token, user: res.body.user, accountId: accounts.body.accounts[0].id as string };
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
