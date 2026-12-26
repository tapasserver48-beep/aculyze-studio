'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-recycle-'));
  process.env.ACULYZE_DATA_DIR = dir;
  process.env.APP_TIMEZONE = 'Asia/Kolkata';
  const auth = require('../src/auth/store');
  const leads = require('../src/leadFinder/store');
  const recycle = require('../src/leadFinder/recycle');
  const inbox = require('../src/inbox/store');
  const morning = require('../src/salesHealth/morning');
  const manager = await auth.createUser(dir, { name: 'Maya', email: 'maya@x.test', password: 'Password123!', role: 'manager' });
  const employee = await auth.createUser(dir, { name: 'Asha', email: 'asha@x.test', password: 'Password123!', role: 'employee', managerId: manager.id });
  await auth.updateUser(dir, employee.id, { managerId: manager.id });
  const now = Date.parse('2027-01-10T01:00:00+05:30');
  const old = (days) => now - days * 86400000;
  const make = async (name, createdAt) => (await leads.saveSearch(dir, employee.id, { what: name, where: 'Coimbatore' }, [{ name, city: 'Coimbatore', source: 'test' }], createdAt)).leads[0];

  const untouched = await make('Untouched', old(8));
  const recent = await make('Recent', old(6));
  const lost = await make('Old lost', old(91));
  leads.updateWork(dir, employee.id, lost.id, { status: 'lost' }, old(91));
  const dnc = await make('Do not contact', old(8));
  leads.addDnc(dir, dnc, { reason: 'test' }, old(1));

  const first = await recycle.runRecycle(dir, now);
  assert.deepStrictEqual(first.recycled.map((x) => x.name).sort(), ['Old lost', 'Untouched']);
  assert.strictEqual(first.skippedDnc, 1);
  assert.strictEqual(leads.leadsOf(dir, employee.id).some((x) => x.name === 'Recent'), true);
  assert.strictEqual(leads.listPool(dir).length, 2);
  assert.strictEqual(leads.listPool(dir).find((x) => x.name === 'Old lost').status, 'lost');

  const threads = await inbox.listThreads(dir, `usr-${manager.id}`);
  assert.strictEqual(threads.length, 1);
  const messages = (await inbox.listMessages(dir, `usr-${manager.id}`, threads[0].peerId))?.messages || [];
  assert.strictEqual(messages.length, 1);
  assert.match(messages[0].body, /2 leads/);
  assert.strictEqual((await recycle.runRecycle(dir, now)).recycled.length, 0);
  assert.strictEqual(leads.listActivity(dir).filter((x) => x.action === 'pool').length, 2);
  assert.strictEqual(await recycle.countFor(dir, manager.id, now), 2);
  assert.match(morning.teamPlan({ dateLabel: 'Sun, 10 Jan', scope: 'your team', groups: [{ name: null, people: [{ name: 'Asha', callTarget: 0, overdue: 0, dueToday: 0, month: { percent: 0, duePercent: 0 }, behind: false, away: false, tasks: null }] }], recycled: 2 }), /Leads: 2 returned to the pool overnight/);

  const given = leads.giveFromPool(dir, leads.listPool(dir).find((x) => x.name === 'Old lost').id, employee.id, now + 1000);
  assert.strictEqual(given.status, 'new');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('lead finder recycle: ok');
})().catch((err) => { console.error(err); process.exit(1); });
