'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const importer = require('../src/salesModel/importer');
const model = require('../src/salesModel/model');
const store = require('../src/salesModel/store');

const csv = 'id,company,status,stage,owner_id,created\nL-1,"Acme, Ltd",open,qualified,7,2026-12-01\nL-2,Beta,won,closed,8,2026-12-02\n';
const p = importer.preview('leads', csv);
assert.strictEqual(p.totalRows, 2);
assert.strictEqual(p.validRows, 2);
assert.strictEqual(p.mapping.id, 'id');
assert.strictEqual(p.rows[0].source, 'csv');
assert.strictEqual(p.rows[0].company_name, 'Acme, Ltd');

const duplicate = importer.preview('leads', 'id,company\nL-1,One\nL-1,Two\n');
assert.strictEqual(duplicate.validRows, 1);
assert.strictEqual(duplicate.duplicateRows, 1);
assert.throws(() => importer.preview('leads', 'company\nAcme\n'), /stable ID/);

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-import-'));
  await store.saveImported(dataDir, 'leads', [model.leadFrom('csv', { id: 'L-1', company: 'Acme', status: 'open' })]);
  const saved = store.read(dataDir);
  assert.strictEqual(saved.leads.length, 1);
  assert.strictEqual(saved.leads[0].source_id, 'L-1');
  assert.strictEqual(saved.syncRuns[0].source, 'csv');
  console.log('sales import: ok');
})().catch((err) => { console.error(err); process.exitCode = 1; });
