'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-execution-api-'));
  process.env.ACULYZE_DATA_DIR = dir;
  const auth = require('../src/auth/store');
  const tasks = require('../src/tasks/store');
  const { createSalesHealthRouter } = require('../src/salesHealth/routes');
  await tasks.ensureSchema();
  const manager = await auth.createUser(dir, { name: 'Manager', email: 'manager@x.test', password: 'Password123!', role: 'manager' });
  const admin = await auth.createUser(dir, { name: 'Admin', email: 'admin@x.test', password: 'Password123!', role: 'admin' });
  const employee = await auth.createUser(dir, { name: 'Employee', email: 'employee@x.test', password: 'Password123!', role: 'employee', managerId: manager.id });
  const outsider = await auth.createUser(dir, { name: 'Outsider', email: 'outsider@x.test', password: 'Password123!', role: 'employee' });
  await auth.updateUser(dir, employee.id, { managerId: manager.id });

  const due = Date.parse('2026-12-24T12:00:00+05:30');
  const done = await tasks.createTask(dir, { title: 'Completed call task', assignedTo: employee.id, assignedBy: manager.id, dueDate: due });
  await tasks.updateTask(dir, done.id, { status: 'completed' });
  await tasks.createTask(dir, { title: 'Open call task', assignedTo: employee.id, assignedBy: manager.id, dueDate: Date.parse('2026-12-25T12:00:00+05:30') });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.get('X-Test-User');
    if (id) {
      const user = [manager, admin, employee, outsider].find((u) => u.id === id);
      if (user) { req.user = auth.publicUser(user); req.authUid = user.id; }
    }
    next();
  });
  app.use('/api/sales-health', createSalesHealthRouter({ dataDir: dir }));
  const server = app.listen(0);
  const call = async (user, url) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/sales-health${url}`, { headers: { 'X-Test-User': user.id } });
    return { status: r.status, body: await r.json() };
  };

  const team = await call(manager, '/execution/summary?from=2026-12-24&to=2026-12-26');
  assert.strictEqual(team.status, 200);
  assert.deepStrictEqual(team.body.people.map((p) => p.id), [employee.id, manager.id]);
  assert.strictEqual(team.body.totals.assigned, 2);
  assert.strictEqual(team.body.totals.completed, 1);
  assert.strictEqual(team.body.people.find((p) => p.id === manager.id).assigned, 0);

  const own = await call(employee, `/execution/people/${employee.id}?from=2026-12-24&to=2026-12-26`);
  assert.strictEqual(own.status, 200);
  assert.strictEqual(own.body.people[0].name, 'Employee');

  const forbidden = await call(employee, `/execution/people/${outsider.id}?from=2026-12-24&to=2026-12-26`);
  assert.strictEqual(forbidden.status, 403);

  const port = server.address().port;
  const csvResponse = await fetch(`http://127.0.0.1:${port}/api/sales-health/execution/export.csv?from=2026-12-24&to=2026-12-26`, { headers: { 'X-Test-User': admin.id } });
  const csvText = await csvResponse.text();
  assert.strictEqual(csvResponse.status, 200);
  assert.match(csvText, /row_type,date,person_id,person_name/);
  const xlsxResponse = await fetch(`http://127.0.0.1:${port}/api/sales-health/execution/export.xlsx?from=2026-12-24&to=2026-12-26`, { headers: { 'X-Test-User': admin.id } });
  assert.strictEqual(xlsxResponse.status, 200);
  const zip = await require('jszip').loadAsync(Buffer.from(await xlsxResponse.arrayBuffer()));
  assert.ok(zip.file('xl/worksheets/sheet1.xml'));
  assert.ok(zip.file('xl/worksheets/sheet2.xml'));

  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('sales execution API: ok');
})().catch((err) => { console.error(err); process.exit(1); });
