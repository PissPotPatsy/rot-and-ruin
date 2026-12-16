/* Import-cycle guard. A cycle between modules makes initialisation order
   decide behaviour and hides the real dependency direction, so the test run
   fails on the first one. Reads relative imports only: every module in src/
   uses those. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';

const ROOT = resolve('src');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function target(from, spec) {
  const base = resolve(dirname(from), spec);
  for (const p of [base + '.ts', base, join(base, 'index.ts')]) {
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      /* try the next form */
    }
  }
  return null;
}

const files = walk(ROOT);
const graph = new Map();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const deps = [];
  // `import x from './y'` and the side-effect form `import './y'`
  for (const m of text.matchAll(/(?:from\s+|import\s+)'(\.[^']+)'/g)) {
    const to = target(file, m[1]);
    if (to) deps.push(to);
  }
  graph.set(file, deps);
}

const cycles = [];
const done = new Set();
const stack = [];
const onStack = new Set();

function visit(file) {
  if (onStack.has(file)) {
    const at = stack.indexOf(file);
    cycles.push(stack.slice(at).concat(file).map((f) => relative(ROOT, f)).join(' -> '));
    return;
  }
  if (done.has(file)) return;
  stack.push(file);
  onStack.add(file);
  for (const dep of graph.get(file) || []) visit(dep);
  stack.pop();
  onStack.delete(file);
  done.add(file);
}
for (const file of files) visit(file);

if (cycles.length > 0) {
  console.error('Import cycles found:');
  for (const c of cycles) console.error('  ' + c);
  process.exit(1);
}
console.log(`cyclesOk (${files.length} modules)`);
