import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DEV_CORS_ORIGINS, parseCorsOrigin } from '../src/config.js';
import { withContractCheck } from './contract.js';
import { testAppOptions } from './helpers.js';

const corsApi = (corsOrigin?: false | string[]) =>
  request(withContractCheck(createApp({ ...testAppOptions, ...(corsOrigin === undefined ? {} : { corsOrigin }) })));

describe('CORS (specs/features/001-authentication.md)', () => {
  describe('CORS_ORIGIN parsing', () => {
    it('AUTH-11: unset means no CORS in production and the Expo web dev server elsewhere', () => {
      for (const raw of [undefined, '', '  ']) {
        expect(parseCorsOrigin(raw, { NODE_ENV: 'production' })).toBe(false);
        expect(parseCorsOrigin(raw, { NODE_ENV: 'development' })).toEqual(['http://localhost:8081']);
        expect(parseCorsOrigin(raw, { NODE_ENV: 'test' })).toEqual(DEV_CORS_ORIGINS);
        expect(parseCorsOrigin(raw, {})).toEqual(DEV_CORS_ORIGINS);
      }
    });

    it('AUTH-11: accepts a comma-separated list of exact origins', () => {
      expect(parseCorsOrigin('https://app.example.com', { NODE_ENV: 'production' })).toEqual(['https://app.example.com']);
      expect(parseCorsOrigin(' https://app.example.com , http://localhost:19006,https://app.example.com ', {})).toEqual([
        'https://app.example.com',
        'http://localhost:19006',
      ]);
      expect(parseCorsOrigin('http://192.168.1.20:8081', {})).toEqual(['http://192.168.1.20:8081']);
    });

    it.each([
      ['*', /\* is refused: it lets any website call the API/],
      ['null', /null is refused/],
      ['https://app.example.com,*', /got "\*"/],
      ['true', /must be a comma-separated list of origins/],
      ['https://app.example.com/', /no path or trailing slash/],
      ['https://app.example.com/login', /got "https:\/\/app.example.com\/login"/],
      ['https://app.example.com:443', /must be a comma-separated list of origins/],
      ['HTTPS://App.example.com', /must be a comma-separated list of origins/],
      ['app.example.com', /must be a comma-separated list of origins/],
      ['ftp://app.example.com', /must be a comma-separated list of origins/],
      ['https://app.example.com,', /got ""/],
    ])('AUTH-11: refuses CORS_ORIGIN=%j', (raw, message) => {
      for (const NODE_ENV of ['production', 'development']) {
        expect(() => parseCorsOrigin(raw, { NODE_ENV })).toThrow(message);
      }
    });
  });

  describe('Responses', () => {
    it('AUTH-11: a listed origin gets itself back, never *, with Vary: Origin', async () => {
      const res = await corsApi(['https://app.example.com', 'http://localhost:8081'])
        .get('/livez')
        .set('Origin', 'https://app.example.com');
      expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com');
      expect(String(res.headers.vary)).toMatch(/\bOrigin\b/);
    });

    it('AUTH-11: any other origin gets no Access-Control-Allow-Origin', async () => {
      for (const origin of ['https://evil.example', 'null', 'https://app.example.com.evil.example', 'http://localhost:8082']) {
        const res = await corsApi(['https://app.example.com', 'http://localhost:8081']).get('/livez').set('Origin', origin);
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin'], origin).toBeUndefined();
      }
    });

    it('AUTH-11: with no allowed origins (production default) the API sends no CORS headers', async () => {
      const res = await corsApi(false).get('/livez').set('Origin', 'https://app.example.com');
      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['access-control-expose-headers']).toBeUndefined();
    });

    it('AUTH-11: outside production the default allows the Expo web dev server only', async () => {
      const allowed = await corsApi().get('/livez').set('Origin', 'http://localhost:8081');
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:8081');
      const other = await corsApi().get('/livez').set('Origin', 'https://evil.example');
      expect(other.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});
