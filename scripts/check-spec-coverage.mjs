#!/usr/bin/env node
// Spec coverage gate: every requirement ID in a spec marked "Implemented" must be covered
// by at least one test whose name starts with the ID (e.g. it('TXN-3: ...')).
//
// Two modes:
// - Static (default; used by the Droid hook and CI's spec-coverage job): reads the test
//   files. Tests that are skipped, todo, expected to fail, conditional, or commented out
//   do not count.
// - Results: `--results <file.json>` (repeatable) reads Jest/Vitest JSON reports, and only
//   tests that ran and passed count. scripts/check-all.sh uses this mode.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const specDir = join(root, 'specs/features');
const testDirs = [join(root, 'apps/api/test'), join(root, 'apps/mobile/__tests__')].filter(existsSync);
const ID = /^([A-Z]+-\d+)[:\s]/;

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Index of the bracket that closes the one at `open`, skipping strings and comments. */
function matchingClose(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return src.length;
    } else if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i <= 0) return src.length;
    } else if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return src.length;
}

const NOT_RUN = new Set(['skip', 'todo', 'fails', 'failing']);

/** Test names in a source file, each marked as counting or not. */
function staticTests(src) {
  // Blank out comments so commented-out tests don't count; keep offsets stable.
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, (m) => ' '.repeat(m.length));
  const skippedRanges = [];
  for (const m of code.matchAll(/\b(?:xdescribe|describe\s*\.\s*(?:skip|todo|skipIf\s*\([^)]*\)|runIf\s*\([^)]*\)))\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    skippedRanges.push([open, matchingClose(code, open)]);
  }
  const tests = [];
  for (const m of code.matchAll(/\b(x?)(it|test)((?:\s*\.\s*\w+)*)\s*\(/g)) {
    const [, x, , chain] = m;
    const modifiers = chain.split('.').map((s) => s.trim()).filter(Boolean);
    let open = m.index + m[0].length - 1;
    // it.each(table)('name', ...), it.skipIf(cond)('name', ...): the name is in the second call.
    const last = modifiers.at(-1);
    if (last === 'each' || last === 'skipIf' || last === 'runIf') {
      const close = matchingClose(code, open);
      const next = /^\s*\(/.exec(code.slice(close + 1));
      if (!next) continue;
      open = close + next[0].length;
    }
    const str = /^\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/.exec(code.slice(open + 1));
    if (!str) continue;
    const conditional = modifiers.includes('skipIf') || modifiers.includes('runIf');
    const counts =
      !x && !conditional && !modifiers.some((mod) => NOT_RUN.has(mod)) && !skippedRanges.some(([a, b]) => m.index > a && m.index < b);
    tests.push({ name: str[2], counts, expectedToFail: modifiers.includes('fails') || modifiers.includes('failing') });
  }
  return tests;
}

const sourceTests = () => testDirs.flatMap(walk).filter((f) => /\.test\.tsx?$/.test(f)).flatMap((f) => staticTests(readFileSync(f, 'utf8')));

// An expected-to-fail test "passes" when the code is still wrong, so it never counts.
// Jest marks those with `failing: true`; Vitest's test.fails has no flag, so names are
// also checked against the source.
function resultTests(file, expectedToFail) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  return (report.testResults ?? []).flatMap((suite) =>
    (suite.assertionResults ?? []).map((t) => ({
      name: t.title,
      counts: t.status === 'passed' && t.failing !== true && !expectedToFail.has(t.title),
    })),
  );
}

const resultFiles = process.argv.flatMap((a, i, all) => (all[i - 1] === '--results' ? [a] : []));
let tests;
if (resultFiles.length) {
  const expectedToFail = new Set(sourceTests().filter((t) => t.expectedToFail).map((t) => t.name));
  tests = resultFiles.flatMap((file) => resultTests(file, expectedToFail));
} else {
  tests = sourceTests();
}

const covered = new Set();
const notCounted = new Set();
for (const t of tests) {
  const id = ID.exec(t.name)?.[1];
  if (!id) continue;
  (t.counts ? covered : notCounted).add(id);
}

console.log(resultFiles.length ? `Mode: test results (${resultFiles.map((f) => basename(f)).join(', ')})` : 'Mode: static (test files)');
let missing = 0;
let checked = 0;
for (const file of readdirSync(specDir).filter((f) => f.endsWith('.md')).sort()) {
  const text = readFileSync(join(specDir, file), 'utf8');
  const status = /\|\s*Status\s*\|\s*([^|]+)\|/.exec(text)?.[1].trim() ?? 'Draft';
  const ids = [...new Set([...text.matchAll(/\*\*([A-Z]+-\d+)\*\*/g)].map((m) => m[1]))];
  if (status !== 'Implemented') {
    console.log(`- ${file}: ${status} (${ids.length} requirements, not enforced yet)`);
    continue;
  }
  const uncovered = ids.filter((id) => !covered.has(id));
  checked += ids.length;
  if (uncovered.length) {
    missing += uncovered.length;
    const detail = uncovered.map((id) => (notCounted.has(id) ? `${id} (only skipped, failing or expected-to-fail tests)` : id));
    console.log(`✗ ${file}: no ${resultFiles.length ? 'passing ' : ''}test covers ${detail.join(', ')}`);
  } else {
    console.log(`✓ ${file}: ${ids.length}/${ids.length} requirements covered`);
  }
}

if (missing) {
  console.error(`\nSpec coverage failed: ${missing} requirement(s) in Implemented specs have no ${resultFiles.length ? 'passing ' : 'running '}test. Add tests named '<ID>: ...' in ${testDirs.map((d) => relative(root, d)).join(' or ')}, or set the spec Status back to Approved.`);
  process.exit(1);
}
console.log(`\nSpec coverage OK (${checked} requirements checked).`);
