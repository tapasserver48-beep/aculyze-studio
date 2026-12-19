/**
 * Front-end imports test (Phase 06 stage 2, plan: docs/plan-split-studio-js.md).
 *
 *   node test/frontend-imports.test.js
 *
 * The page scripts in public/js are browser modules, so a name imported from a file that does not
 * export it only fails in the browser, and then the whole page stops. This reads every module
 * under public/js and checks, without a browser:
 *   - each relative import points to a file that exists
 *   - each imported name is exported by that file
 *   - no file exports the same name twice, and no file imports the same name twice
 *   - every page script loaded by public/index.html exists
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'public');
const JS = path.join(ROOT, 'js');

function listJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return listJs(p);
    return d.name.endsWith('.js') ? [p] : [];
  });
}

// Exports and imports are matched at the start of a line (or right after a closing comment),
// which is how every file here writes them.
function exportsOf(src) {
  const code = src;
  const names = [];
  for (const m of code.matchAll(/(?:^|\*\/)[ \t]*export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of code.matchAll(/(?:^|\*\/)[ \t]*export\s+class\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of code.matchAll(/(?:^|\*\/)[ \t]*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of code.matchAll(/(?:^|\*\/)[ \t]*export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',').map((s) => s.trim()).filter(Boolean)) names.push(part.split(/\s+as\s+/).pop().trim());
  }
  if (/(?:^|\*\/)[ \t]*export\s+default\b/m.test(code)) names.push('default');
  return names;
}

function importsOf(src) {
  const out = [];
  for (const m of src.matchAll(/^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
    const names = m[1].split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [imported, local] = s.split(/\s+as\s+/).map((x) => x.trim());
      return { imported, local: local || imported };
    });
    out.push({ from: m[2], names });
  }
  return out;
}

const files = listJs(JS);
const sources = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
let checked = 0;

for (const [file, src] of sources) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const exported = exportsOf(src);
  const dupe = exported.find((n, i) => exported.indexOf(n) !== i);
  assert.ok(!dupe, `${rel} exports ${dupe} twice`);

  const locals = [];
  for (const { from, names } of importsOf(src)) {
    if (!from.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), from.split('?')[0]);
    assert.ok(sources.has(target), `${rel} imports ${from}, which does not exist`);
    const theirs = exportsOf(sources.get(target));
    for (const { imported, local } of names) {
      assert.ok(theirs.includes(imported), `${rel} imports ${imported} from ${from}, which does not export it`);
      locals.push(local);
      checked++;
    }
  }
  const twice = locals.find((n, i) => locals.indexOf(n) !== i);
  assert.ok(!twice, `${rel} imports ${twice} twice`);
}

// Every script the page loads must exist.
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
  if (/^https?:/.test(m[1])) continue;
  const p = path.join(ROOT, m[1].split('?')[0].replace(/^\//, ''));
  assert.ok(fs.existsSync(p), `index.html loads ${m[1]}, which does not exist`);
}

console.log(`  ✓ ${checked} imported names across ${files.length} files all exist`);
console.log('\n1 passed');
