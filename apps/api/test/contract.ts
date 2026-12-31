import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Application, NextFunction, Request, Response } from 'express';
import express from 'express';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { parse } from 'yaml';

// specs/api/openapi.yaml is the contract between the app and the API (docs/SDLC.md). Every
// response a test produces is checked against it, so the contract can't drift from the code
// unnoticed: an undocumented route or status, a body that breaks its schema, or a custom
// header the contract doesn't list fails the test that produced it.

const specPath = resolve(import.meta.dirname, '../../../specs/api/openapi.yaml');

type Json = Record<string, any>;
interface Operation {
  method: string;
  template: string;
  pattern: RegExp;
  responses: Json;
  secured: boolean;
}

/** Headers set by Express, Node, helmet and cors rather than by the API's own code. */
const INFRASTRUCTURE_HEADERS = new Set([
  'access-control-allow-credentials',
  'access-control-allow-origin',
  'access-control-expose-headers',
  'connection',
  'content-length',
  'content-security-policy',
  'content-type',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'date',
  'etag',
  'keep-alive',
  'origin-agent-cluster',
  'referrer-policy',
  'strict-transport-security',
  'transfer-encoding',
  'vary',
  'x-content-type-options',
  'x-dns-prefetch-control',
  'x-download-options',
  'x-frame-options',
  'x-permitted-cross-domain-policies',
  'x-xss-protection',
]);

export function loadContract(source = readFileSync(specPath, 'utf8')) {
  const spec = parse(source) as Json;
  // ajv-formats is CommonJS; its default export arrives wrapped under ESM.
  const addFormats = ((addFormatsModule as any).default ?? addFormatsModule) as (ajv: Ajv2020) => void;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(spec, 'openapi');

  // A path with its own `servers` (such as /metrics on the metrics port) is not served by the API app.
  const operations: Operation[] = Object.entries(spec.paths as Json)
    .filter(([, item]) => !(item as Json).servers)
    .flatMap(([template, item]) =>
    Object.entries(item as Json)
      .filter(([method]) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
      .map(([method, op]) => ({
        method,
        template,
        // Express routes case-insensitively and ignores one trailing slash by default.
        pattern: new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}/?$`, 'i'),
        responses: (op as Json).responses ?? {},
        secured: ((op as Json).security ?? spec.security ?? []).length > 0,
      })),
  );

  const deref = (obj: Json): Json => {
    if (typeof obj?.$ref !== 'string') return obj;
    const target = obj.$ref
      .replace(/^#\//, '')
      .split('/')
      .reduce((node: Json, part: string) => node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
    return deref(target);
  };
  const pointer = (path: string[]) => `openapi#/${path.map((p) => p.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
  const validators = new Map<string, ValidateFunction>();

  function validateAgainst(responsePath: string[], body: unknown, what: string): string[] {
    const id = pointer([...responsePath, 'content', 'application/json', 'schema']);
    let validate = validators.get(id);
    if (!validate) {
      validate = ajv.compile({ $ref: id });
      validators.set(id, validate);
    }
    if (validate(body)) return [];
    return (validate.errors ?? []).map(
      (e) => `${what}: body${e.instancePath} ${e.message}${e.params && 'additionalProperty' in e.params ? ` (${e.params.additionalProperty})` : ''}`,
    );
  }

  /** Returns what is wrong with one response, or an empty list. */
  function check(method: string, url: string, status: number, headers: Json, body: unknown): string[] {
    const path = url.split('?')[0]!;
    const op = operations.find((o) => o.method === method.toLowerCase() && o.pattern.test(path));
    if (!op) {
      // Unknown routes are not in the contract by definition; they still owe the NFR-4 error shape.
      if (status === 404) return validateAgainst(['components', 'responses', 'Error'], body, `${method.toUpperCase()} ${path} → 404`);
      return [`${method.toUpperCase()} ${path} → ${status}: route is not in openapi.yaml`];
    }
    const what = `${method.toUpperCase()} ${op.template} → ${status}`;

    const responseKey = String(status) in op.responses ? String(status) : `${String(status)[0]}XX` in op.responses ? `${String(status)[0]}XX` : undefined;
    if (!responseKey) return [`${what}: status ${status} is not documented for ${method.toUpperCase()} ${op.template}`];

    const problems: string[] = [];
    const response = deref(op.responses[responseKey]);
    const documentedHeaders = Object.keys(response.headers ?? {}).map((h) => h.toLowerCase());
    for (const name of Object.keys(headers)) {
      if (!INFRASTRUCTURE_HEADERS.has(name.toLowerCase()) && !documentedHeaders.includes(name.toLowerCase())) {
        problems.push(`${what}: header ${name} is not documented`);
      }
    }
    for (const [name, header] of Object.entries(response.headers ?? {})) {
      if (deref(header as Json).required && !(name.toLowerCase() in headers)) problems.push(`${what}: required header ${name} is missing`);
    }

    const schemaPath = ['paths', op.template, op.method, 'responses', responseKey];
    const raw = op.responses[responseKey] as Json;
    const resolvedPath = typeof raw.$ref === 'string' ? raw.$ref.replace(/^#\//, '').split('/') : schemaPath;
    if (response.content?.['application/json']?.schema) {
      problems.push(...validateAgainst(resolvedPath, body, what));
    } else if (body !== undefined && body !== '' && !(typeof body === 'object' && body !== null && Object.keys(body).length === 0)) {
      problems.push(`${what}: returns a body but openapi.yaml documents none`);
    }
    return problems;
  }

  return { check, operations };
}

const contract = loadContract();
const violations: string[] = [];

/** Wraps the app so every JSON response is checked; read the results with takeViolations(). */
export function withContractCheck(app: Application): Application {
  const outer = express();
  outer.use((req: Request, res: Response, next: NextFunction) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      // Check what goes over the wire (Dates become strings), not the in-memory object.
      const wire = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
      violations.push(...contract.check(req.method, req.originalUrl, res.statusCode, res.getHeaders(), wire));
      return json(body);
    };
    next();
  });
  outer.use(app);
  return outer;
}

export function takeViolations(): string[] {
  return violations.splice(0);
}
