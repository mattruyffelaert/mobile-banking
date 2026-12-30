#!/usr/bin/env node
// Spec coverage gate: every requirement ID in a spec marked "Implemented" must be
// referenced by at least one test name (e.g. it('TXN-3: ...')). Used by CI and a Droid hook.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const specDir = join(root, 'specs/features');
const testDirs = {
  api: join(root, 'apps/api/test'),
  mobile: join(root, 'apps/mobile/__tests__'),
};

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const testTextByTier = Object.fromEntries(
  Object.entries(testDirs).map(([tier, dir]) => [
    tier,
    walk(dir)
      .filter((f) => /\.test\.tsx?$/.test(f))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n'),
  ]),
);
const references = (text, id) => new RegExp(`['"\`]${id}[:\\s]`).test(text);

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
  const coveredBy = Object.fromEntries(
    Object.entries(testTextByTier).map(([tier, testText]) => [tier, ids.filter((id) => references(testText, id))]),
  );
  const uncovered = ids.filter((id) => !Object.values(coveredBy).some((covered) => covered.includes(id)));
  const byTier = Object.entries(coveredBy).map(([tier, covered]) => `${tier} ${covered.length}`).join(', ');
  checked += ids.length;
  if (uncovered.length) {
    missing += uncovered.length;
    console.log(`✗ ${file}: no test references ${uncovered.join(', ')} (${byTier})`);
  } else {
    console.log(`✓ ${file}: ${ids.length}/${ids.length} requirements covered (${byTier})`);
  }
}

if (missing) {
  const dirs = Object.values(testDirs).map((d) => relative(root, d)).join(' or ');
  console.error(`\nSpec coverage failed: ${missing} requirement(s) in Implemented specs have no test. Add tests named '<ID>: ...' in ${dirs}, or set the spec Status back to Approved.`);
  process.exit(1);
}
console.log(`\nSpec coverage OK (${checked} requirements checked).`);
