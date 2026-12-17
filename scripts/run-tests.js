#!/usr/bin/env node
/**
 * Runs every test file in test/ (*.test.js), each in its own Node process, one after the other.
 * Each file sets its own clock, data folder and environment, so they must not share a process.
 * Exits with 1 when any file fails or takes too long, so GitHub and Render can stop a deploy.
 *
 *   npm test                 all files
 *   npm test -- sales email  only files whose name contains one of these words
 *
 * test/admin-api.smoke.mjs is left out: it needs a server running on localhost:3000.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'test');
const LIMIT_MS = Number(process.env.TEST_FILE_TIMEOUT_MS) || 5 * 60 * 1000;
const words = process.argv.slice(2).map((w) => w.toLowerCase());

const files = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.test.js'))
  .filter((f) => !words.length || words.some((w) => f.toLowerCase().includes(w)))
  .sort();

// The tests must never touch real services or the real database.
const env = { ...process.env };
for (const k of ['DATABASE_URL', 'LMS_API_KEY', 'NVIDIA_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'META_APP_SECRET', 'LANGFUSE_ENABLED', 'GOOGLE_SEARCH_KEY']) delete env[k];

function run(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const out = [];
    const child = spawn(process.execPath, [path.join(DIR, file)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => out.push(b));
    const timer = setTimeout(() => { out.push(Buffer.from(`\nStopped after ${LIMIT_MS / 1000} s.\n`)); child.kill('SIGKILL'); }, LIMIT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ file, ok: code === 0 && !signal, ms: Date.now() - started, output: Buffer.concat(out).toString() });
    });
  });
}

(async () => {
  if (!files.length) { console.error('No test files match.'); process.exit(1); }
  const started = Date.now();
  const failed = [];
  for (const file of files) {
    const r = await run(file);
    console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${file}  (${(r.ms / 1000).toFixed(1)} s)`);
    if (!r.ok) failed.push(r);
  }
  // The whole output of a failing file: the failing lines can be anywhere in it.
  for (const r of failed) console.log(`\n----- ${r.file} -----\n${r.output.trim().split('\n').slice(-400).join('\n')}`);
  console.log(`\n${files.length - failed.length} of ${files.length} test files passed in ${((Date.now() - started) / 1000).toFixed(0)} s.`);
  process.exit(failed.length ? 1 : 0);
})();
