#!/usr/bin/env node
// Spec coverage gate: every requirement ID in a spec marked "Implemented" must be
// referenced by at least one test name (e.g. it('TXN-3: ...')). Used by CI and a Droid hook.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const specDir = join(root, 'specs/features');
const testDirs = [join(root, 'apps/api/test')];

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const testText = testDirs.flatMap(walk).filter((f) => /\.test\.tsx?$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');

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
  const uncovered = ids.filter((id) => !new RegExp(`['"\`]${id}[:\\s]`).test(testText));
  checked += ids.length;
  if (uncovered.length) {
    missing += uncovered.length;
    console.log(`✗ ${file}: no test references ${uncovered.join(', ')}`);
  } else {
    console.log(`✓ ${file}: ${ids.length}/${ids.length} requirements covered`);
  }
}

if (missing) {
  console.error(`\nSpec coverage failed: ${missing} requirement(s) in Implemented specs have no test. Add tests named '<ID>: ...' in ${relative(root, testDirs[0])}, or set the spec Status back to Approved.`);
  process.exit(1);
}
console.log(`\nSpec coverage OK (${checked} requirements checked).`);
