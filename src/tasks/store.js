/**
 * Task Management Registry — central task engine for AI and human employees.
 *
 * Tasks are assigned to either a human user (id: usr-*) or an AI employee (id: emp-ai-*).
 *
 * Storage: data/tasks/ directory (JSON) or PostgreSQL table when DATABASE_URL is set.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

const TASK_STATUS = {
  TODO: 'todo',
  IN_PROGRESS: 'in_progress',
  PENDING: 'pending',
  UNDER_REVIEW: 'under_review',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
};

const TASK_PRIORITY = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  URGENT: 'urgent',
};

const ASSIGNMENT_TYPES = {
  HUMAN: 'human',
  AI: 'ai',
};

const PENDING_REASONS = {
  WAITING_FOR_INFO: 'waiting_for_info',
  AWAITING_APPROVAL: 'awaiting_approval',
  BLOCKED: 'blocked',
  DEFERRED: 'deferred',
};

function generateTaskId() {
  return 'task-' + crypto.randomUUID().substring(0, 12);
}

const tasksDir = (dataDir) => path.join(dataDir, 'tasks');
const taskFile = (dataDir, status) => path.join(dataDir, 'tasks', `${status}.json`);

function readTasksFile(dataDir) {
  try {
    const file = path.join(dataDir, 'tasks', 'all.json');
    const content = fs.readFileSync(file, 'utf8');
    return JSON.parse(content);
  } catch {
    return { tasks: [] };
  }
}

function writeTasksFile(dataDir, doc) {
  const dir = tasksDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'all.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// ---------- PostgreSQL Support ----------

async function ensureSchema() {
  if (!pg.enabled()) {
    const dataDir = process.env.ACULYZE_DATA_DIR;
    const file = path.join(dataDir, 'tasks', 'all.json');
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ tasks: [] }, null, 2), 'utf8');
    }
    return;
  }

  await pg.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id                    TEXT PRIMARY KEY,
      task_code             TEXT NOT NULL,
      title                 TEXT NOT NULL,
      description           TEXT,
      assigned_to_type      TEXT NOT NULL CHECK (assigned_to_type IN ('human', 'ai')),
      assigned_to_id        TEXT NOT NULL,
      assigned_by_type      TEXT NOT NULL CHECK (assigned_by_type IN ('human', 'ai')),
      assigned_by_id        TEXT NOT NULL,
      priority              TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      status                TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'pending', 'under_review', 'completed', 'cancelled')),
      start_date            BIGINT,
      due_date              BIGINT,
      completed_at          BIGINT,
      pending_reason        TEXT,
      parent_task_id        TEXT,
      initiating_user_id    TEXT,
      expected_deliverable  TEXT,
      dependencies          JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at            BIGINT NOT NULL,
      updated_at            BIGINT NOT NULL
    )
  `);

  // Phase 03.3 — delegation metadata on the existing tasks table (no new
  // task system). ALTER ... IF NOT EXISTS keeps idempotent boot safe.
  await pg.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS parent_task_id TEXT');
  await pg.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS initiating_user_id TEXT');
  await pg.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS expected_deliverable TEXT');
  await pg.query("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS dependencies JSONB NOT NULL DEFAULT '[]'::jsonb");
  await pg.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS progress INTEGER');

  // Phase 06 Stage 2 — target on a task
  await pg.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS target_count INTEGER');
  await pg.query("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS target_unit TEXT");

  // Target logs table: one entry per task per day showing achieved count
  // Phase 06 Stage 3: source field tracks if count came from 'manual' user input or 'sales' sync
  await pg.query(`
    CREATE TABLE IF NOT EXISTS task_target_logs (
      id            TEXT PRIMARY KEY,
      task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      date          INTEGER NOT NULL,           -- YYYYMMDD format
      achieved      INTEGER NOT NULL DEFAULT 0, -- what was logged today (higher wins)
      source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'sales')),
      notes         TEXT,
      created_at    BIGINT NOT NULL,
      updated_at    BIGINT NOT NULL
    )
  `);
  // Databases created in Stage 2 have this table WITHOUT source: CREATE TABLE
  // IF NOT EXISTS does not alter an existing table, and the index below (and the
  // merge) would crash the boot with `column "source" does not exist`.
  await pg.query("ALTER TABLE task_target_logs ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual'");
  await pg.query('CREATE INDEX IF NOT EXISTS idx_target_logs_task ON task_target_logs (task_id)');
  await pg.query('CREATE INDEX IF NOT EXISTS idx_target_logs_date ON task_target_logs (date)');
  // Source index for efficient querying by origin
  await pg.query('CREATE INDEX IF NOT EXISTS idx_target_logs_source ON task_target_logs (source)');

  // Indexes for efficient querying
  await pg.query('CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON tasks (assigned_to_type, assigned_to_id)');
  await pg.query('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status)');
  await pg.query('CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks (due_date)');
  await pg.query('CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks (priority)');
  await pg.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_code ON tasks (task_code)');
  await pg.query('CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks (created_at DESC)');

  // Activity table
  await pg.query(`
    CREATE TABLE IF NOT EXISTS task_activity (
      id            TEXT PRIMARY KEY,
      task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      actor_type    TEXT NOT NULL CHECK (actor_type IN ('human', 'ai')),
      actor_id      TEXT NOT NULL,
      action        TEXT NOT NULL,
      details       JSONB,
      created_at    BIGINT NOT NULL
    )
  `);
  await pg.query('CREATE INDEX IF NOT EXISTS idx_task_activity_task ON task_activity (task_id)');

  // Comments table
  await pg.query(`
    CREATE TABLE IF NOT EXISTS task_comments (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      author_type TEXT NOT NULL CHECK (author_type IN ('human', 'ai')),
      author_id   TEXT NOT NULL,
      content     TEXT NOT NULL,
      created_at  BIGINT NOT NULL
    )
  `);
  await pg.query('CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments (task_id)');

  // Migrate from JSON if tables are empty
  const { rows: taskCount } = await pg.query('SELECT COUNT(*) AS cnt FROM tasks');
  if (Number(taskCount[0].cnt) === 0) { // Postgres returns COUNT(*) as text
    const dataDir = process.env.ACULYZE_DATA_DIR;
    const jsonData = readTasksFile(dataDir);
    for (const t of jsonData.tasks || []) {
      await pg.query(
        `INSERT INTO tasks (id, task_code, title, description, assigned_to_type, assigned_to_id,
          assigned_by_type, assigned_by_id, priority, status, start_date, due_date, completed_at,
          pending_reason, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [t.id, t.task_code, t.title, t.description, t.assigned_to_type, t.assigned_to_id,
         t.assigned_by_type, t.assigned_by_id, t.priority, t.status, t.start_date, t.due_date,
         t.completed_at, t.pending_reason, t.created_at, t.updated_at]
      );
    }
  }
}

// ---------- Main Functions ----------

const now = () => Date.now();

function calcOverdue(task) {
  if (task.status === 'completed') return false;
  if (!task.due_date) return false;
  return Number(task.due_date) < Date.now();
}

async function listTasks(dataDir, filters = {}) {
  const { assignedTo, visibleTo, status, priority, employeeType, limit = 100, offset = 0 } = filters;

  if (pg.enabled()) {
    const params = [];
    const conditions = [];
    let idx = 1;

    if (assignedTo) {
      // Outer parens matter: without them `A OR B AND status = …` ignores the
      // other filters for every human-assigned row.
      conditions.push(`((assigned_to_type = 'human' AND assigned_to_id = $${idx++}) OR (assigned_to_type = 'ai' AND assigned_to_id = $${idx++}))`);
    }
    // visibleTo: tasks assigned to this user OR requested by them (they
    // assigned it, or started it) - e.g. tasks an employee gave an AI.
    if (visibleTo) {
      conditions.push(`(assigned_to_id = $${idx++} OR assigned_by_id = $${idx++} OR initiating_user_id = $${idx++})`);
    }
    if (status) {
      conditions.push(`status = $${idx++}`);
    }
    if (priority) {
      conditions.push(`priority = $${idx++}`);
    }
    if (employeeType) {
      conditions.push(`assigned_to_type = $${idx++}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pg.query(
      `SELECT * FROM tasks ${where} ORDER BY due_date NULLS LAST, created_at DESC LIMIT $${idx++} OFFSET $${idx++}`,
      [...(typeof assignedTo === 'object' ? [assignedTo.human, assignedTo.ai] : assignedTo ? [assignedTo, assignedTo] : []),
       ...(visibleTo ? [visibleTo, visibleTo, visibleTo] : []),
       status, priority, employeeType, limit, offset].filter(x => x !== undefined)
    );
    return rows.map(r => ({ ...r, created_at: Number(r.created_at), updated_at: Number(r.updated_at), start_date: r.start_date ? Number(r.start_date) : null, due_date: r.due_date ? Number(r.due_date) : null, completed_at: r.completed_at ? Number(r.completed_at) : null }));
  }

  const doc = readTasksFile(dataDir);
  let tasks = doc.tasks || [];

  if (assignedTo) {
    tasks = tasks.filter(t => t.assigned_to_id === assignedTo || t.assigned_to_id === assignedTo);
  }
  if (visibleTo) {
    tasks = tasks.filter(t => t.assigned_to_id === visibleTo || t.assigned_by_id === visibleTo || t.initiating_user_id === visibleTo);
  }
  if (status) {
    tasks = tasks.filter(t => t.status === status);
  }
  if (priority) {
    tasks = tasks.filter(t => t.priority === priority);
  }
  if (employeeType) {
    tasks = tasks.filter(t => t.assigned_to_type === employeeType);
  }

  return tasks.slice(offset, offset + limit);
}

async function getTask(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM tasks WHERE id = $1', [id]);
    if (!rows.length) return null;
    const r = rows[0];
    return { ...r, created_at: Number(r.created_at), updated_at: Number(r.updated_at), start_date: r.start_date ? Number(r.start_date) : null, due_date: r.due_date ? Number(r.due_date) : null, completed_at: r.completed_at ? Number(r.completed_at) : null };
  }
  const doc = readTasksFile(dataDir);
  return doc.tasks.find(t => t.id === id) || null;
}

async function createTask(dataDir, { title, description, assignedTo, assignedBy, priority = 'medium', dueDate, parentTaskId = null, initiatingUserId = null, expectedDeliverable = '', dependencies = [], targetCount = null, targetUnit = null }) {
  const ts = now();
  const id = generateTaskId();
  const assignedToObj = typeof assignedTo === 'object' ? assignedTo : { type: 'human', id: assignedTo };
  const assignedByObj = typeof assignedBy === 'object' ? assignedBy : { type: 'human', id: assignedBy };

  const task = {
    id,
    task_code: id,
    title: title || 'Untitled',
    description: description || '',
    assigned_to_type: assignedToObj.type,
    assigned_to_id: assignedToObj.id,
    assigned_by_type: assignedByObj.type,
    assigned_by_id: assignedByObj.id,
    priority: priority || 'medium',
    status: 'todo',
    start_date: null,
    // Accept an ISO string or epoch ms; never store NaN.
    due_date: (() => {
      if (!dueDate) return null;
      const ms = typeof dueDate === 'number' ? dueDate : Date.parse(dueDate);
      return Number.isFinite(ms) ? ms : null;
    })(),
    completed_at: null,
    // Phase 03.3 delegation metadata (§5)
    parent_task_id: parentTaskId || null,
    initiating_user_id: initiatingUserId || null,
    expected_deliverable: expectedDeliverable || '',
    dependencies: Array.isArray(dependencies) ? dependencies : [],
    // Phase 06 Stage 2 — target on a task
    target_count: targetCount,
    target_unit: targetUnit ?? null,
    created_at: ts,
    updated_at: ts,
  };

  // The activity line refers to the task, so in Postgres the task must exist first.
  const logAssigned = async () => {
    await addActivity(dataDir, { taskId: id, actorType: assignedByObj.type, actorId: assignedByObj.id, action: 'assigned', details: { assignedTo: assignedToObj.id } });
    require('../reliability/events').record({ kind: 'task', name: 'created', userId: assignedByObj.type === 'human' ? assignedByObj.id : '', detail: { to: assignedToObj.type, by: assignedByObj.type, priority: task.priority } });
  };

  if (pg.enabled()) {
    await pg.query(
      `INSERT INTO tasks (id, task_code, title, description, assigned_to_type, assigned_to_id,
        assigned_by_type, assigned_by_id, priority, status, start_date, due_date, completed_at,
        pending_reason, parent_task_id, initiating_user_id, expected_deliverable, dependencies,
        target_count, target_unit, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [task.id, task.task_code, task.title, task.description, task.assigned_to_type, task.assigned_to_id,
       task.assigned_by_type, task.assigned_by_id, task.priority, task.status, task.start_date, task.due_date,
       task.completed_at, task.pending_reason ?? null, task.parent_task_id, task.initiating_user_id,
       task.expected_deliverable, JSON.stringify(task.dependencies), task.target_count, task.target_unit,
       task.created_at, task.updated_at]
    );
    await logAssigned();
    return task;
  }

  const doc = readTasksFile(dataDir);
  doc.tasks.push(task);
  writeTasksFile(dataDir, doc);
  await logAssigned();
  return task;
}

// Columns updateTask may write. Keys are interpolated into SQL as column
// names, so anything outside this list is dropped — never trust caller keys.
const UPDATABLE_COLUMNS = new Set([
  'title', 'description', 'assigned_to_type', 'assigned_to_id', 'priority', 'status',
  'start_date', 'due_date', 'completed_at', 'pending_reason', 'parent_task_id',
  'initiating_user_id', 'expected_deliverable', 'dependencies', 'progress', 'updated_at',
  'target_count', 'target_unit',
]);

async function updateTask(dataDir, id, updates) {
  // When a task is marked done it gets the time it was finished (monthly report, "Done this
  // week"); when it is opened again, that time is cleared. A caller may set its own.
  if (updates && updates.status && !Object.prototype.hasOwnProperty.call(updates, 'completed_at')) {
    updates = { ...updates, completed_at: updates.status === 'completed' ? now() : null };
  }
  const task = await updateTaskRow(dataDir, id, updates);
  // Task success rate: how tasks end (completed, cancelled, sent for review …).
  if (task && updates && updates.status) {
    require('../reliability/events').record({ kind: 'task', name: `status ${updates.status}`, detail: { to: task.assigned_to_type, priority: task.priority, ageMs: Date.now() - Number(task.created_at) } });
  }
  return task;
}

async function updateTaskRow(dataDir, id, updates) {
  const nowTs = now();
  const updatesWithTs = {};
  for (const [k, v] of Object.entries({ ...(updates || {}), updated_at: nowTs })) {
    if (UPDATABLE_COLUMNS.has(k)) updatesWithTs[k] = v;
  }

  if (pg.enabled()) {
    const fields = [];
    const params = [];
    let idx = 1;
    for (const [k, v] of Object.entries(updatesWithTs)) {
      fields.push(`${k} = $${idx++}`);
      params.push(k === 'dependencies' ? JSON.stringify(Array.isArray(v) ? v : []) : v);
    }
    params.push(id);

    const result = await pg.query(`UPDATE tasks SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`, params);
    if (!result.rows.length) return null;
    const r = result.rows[0];
    return { ...r, created_at: Number(r.created_at), updated_at: Number(r.updated_at), start_date: r.start_date ? Number(r.start_date) : null, due_date: r.due_date ? Number(r.due_date) : null, completed_at: r.completed_at ? Number(r.completed_at) : null };
  }

  const doc = readTasksFile(dataDir);
  const idx = doc.tasks.findIndex(t => t.id === id);
  if (idx === -1) return null;
  doc.tasks[idx] = { ...doc.tasks[idx], ...updatesWithTs };
  writeTasksFile(dataDir, doc);
  return doc.tasks[idx];
}

async function deleteTask(dataDir, id) {
  if (pg.enabled()) {
    const result = await pg.query('DELETE FROM tasks WHERE id = $1 RETURNING id', [id]);
    return result.rows.length > 0;
  }
  const doc = readTasksFile(dataDir);
  const idx = doc.tasks.findIndex(t => t.id === id);
  if (idx === -1) return false;
  doc.tasks.splice(idx, 1);
  writeTasksFile(dataDir, doc);
  // Postgres removes these with the task (ON DELETE CASCADE); the files must do the same.
  for (const [name, key] of [['activity.json', 'activities'], ['comments.json', 'comments']]) {
    const file = path.join(dataDir, 'tasks', name);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      data[key] = (data[key] || []).filter((x) => x.task_id !== id);
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch { /* no file yet */ }
  }
  return true;
}

// ---------- Activity & Comments ----------

async function addActivity(dataDir, { taskId, actorType, actorId, action, details }) {
  if (!pg.enabled()) {
    const activity = {
      id: crypto.randomUUID(),
      task_id: taskId,
      actor_type: actorType,
      actor_id: actorId,
      action,
      details,
      created_at: Date.now(),
    };
    const file = path.join(dataDir, 'tasks', 'activity.json');
    const acts = { activities: [] };
    try { acts.activities = JSON.parse(fs.readFileSync(file, 'utf8')).activities; } catch {}
    acts.activities.push(activity);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(acts, null, 2), 'utf8');
    return activity;
  }

  const activity = {
    id: crypto.randomUUID(),
    task_id: taskId,
    actor_type: actorType,
    actor_id: actorId,
    action,
    details: JSON.stringify(details || {}),
    created_at: Date.now(),
  };
  await pg.query(
    `INSERT INTO task_activity (id, task_id, actor_type, actor_id, action, details, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [activity.id, activity.task_id, activity.actor_type, activity.actor_id, activity.action, activity.details, activity.created_at]
  );
  return activity;
}

async function getTaskActivity(dataDir, taskId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM task_activity WHERE task_id = $1 ORDER BY created_at ASC', [taskId]);
    return rows.map(r => ({ ...r, created_at: Number(r.created_at) }));
  }
  const file = path.join(dataDir, 'tasks', 'activity.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (data.activities || []).filter(a => a.task_id === taskId).sort((a, b) => a.created_at - b.created_at);
  } catch {
    return [];
  }
}

async function addComment(dataDir, { taskId, authorType, authorId, content }) {
  const comment = {
    id: crypto.randomUUID(),
    task_id: taskId,
    author_type: authorType,
    author_id: authorId,
    content,
    created_at: Date.now(),
  };

  if (pg.enabled()) {
    await pg.query(
      `INSERT INTO task_comments (id, task_id, author_type, author_id, content, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [comment.id, comment.task_id, comment.author_type, comment.author_id, comment.content, comment.created_at]
    );
    return comment;
  }

  const file = path.join(dataDir, 'tasks', 'comments.json');
  const data = { comments: [] };
  try { data.comments = JSON.parse(fs.readFileSync(file, 'utf8')).comments; } catch {}
  data.comments.push(comment);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return comment;
}

async function getTaskComments(dataDir, taskId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM task_comments WHERE task_id = $1 ORDER BY created_at ASC', [taskId]);
    return rows.map(r => ({ ...r, created_at: Number(r.created_at) }));
  }
  const file = path.join(dataDir, 'tasks', 'comments.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (data.comments || []).filter(c => c.task_id === taskId).sort((a, b) => a.created_at - b.created_at);
  } catch {
    return [];
  }
}

// ---------- Reports ----------

async function getMonthlyReport(dataDir, { employeeId, employeeType, year, month, assigneeIds = null }) {
  // `month` is 1-based (1 = January); Date() months are 0-based.
  const from = new Date(year, month - 1, 1).getTime();
  const to = new Date(year, month, 0).getTime() + 86399999;

  const tasks = await listTasks(dataDir, { limit: 10000 });
  let filtered = tasks.filter(t => Number(t.created_at) >= from && Number(t.created_at) <= to);

  if (employeeId) {
    filtered = filtered.filter(t => t.assigned_to_id === employeeId);
  }
  if (employeeType) {
    filtered = filtered.filter(t => t.assigned_to_type === employeeType);
  }
  // A manager's report: their own and their team's tasks only.
  if (Array.isArray(assigneeIds)) {
    const ids = new Set(assigneeIds);
    filtered = filtered.filter(t => t.assigned_to_type === 'human' && ids.has(t.assigned_to_id));
  }

  const stats = {
    total: filtered.length,
    completed: filtered.filter(t => t.status === 'completed').length,
    pending: filtered.filter(t => t.status === 'pending').length,
    in_progress: filtered.filter(t => t.status === 'in_progress').length,
    overdue: filtered.filter(t => calcOverdue(t)).length,
    todo: filtered.filter(t => t.status === 'todo').length,
    under_review: filtered.filter(t => t.status === 'under_review').length,
    cancelled: filtered.filter(t => t.status === 'cancelled').length,
    by_priority: {
      low: filtered.filter(t => t.priority === 'low').length,
      medium: filtered.filter(t => t.priority === 'medium').length,
      high: filtered.filter(t => t.priority === 'high').length,
      urgent: filtered.filter(t => t.priority === 'urgent').length,
    },
    by_employee: {},
  };
  stats.completedRate = stats.total ? Math.round((stats.completed / stats.total) * 100) : 0;

  for (const t of filtered) {
    const key = t.assigned_to_type + ':' + t.assigned_to_id;
    if (!stats.by_employee[key]) stats.by_employee[key] = { total: 0, completed: 0, overdue: 0 };
    stats.by_employee[key].total++;
    if (t.status === 'completed') stats.by_employee[key].completed++;
    if (calcOverdue(t)) stats.by_employee[key].overdue++;
  }

  return { stats, period: { year, month, start: from, end: to } };
}

// ---------- Target Logs (Phase 06 Stage 2) ----------

/** Format date as YYYYMMDD */
function formatDateKey(date) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

/** Get today's date key in the company's timezone */
function todayKey() {
  const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  const now = new Date();
  // Use Intl to get date in specific timezone
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const y = parts.find(p => p.type === 'year').value;
  const m = parts.find(p => p.type === 'month').value;
  const d = parts.find(p => p.type === 'day').value;
  return `${y}${m}${d}`;
}

/** Add or update a target log entry for today */
async function addTargetLog(dataDir, { taskId, achieved, notes, source = 'manual' }) {
  const date = todayKey();
  const logId = `${taskId}-${date}`;
  const ts = Date.now();

  const log = {
    id: logId,
    task_id: taskId,
    date,
    achieved,
    source,
    notes: notes || null,
    created_at: ts,
    updated_at: ts,
  };

  if (pg.enabled()) {
    const existing = await pg.query('SELECT id FROM task_target_logs WHERE task_id = $1 AND date = $2', [taskId, date]);
    if (existing.rows.length) {
      await pg.query(
        'UPDATE task_target_logs SET achieved = $1, notes = $2, source = $3, updated_at = $4 WHERE task_id = $5 AND date = $6',
        [achieved, notes || null, source, ts, taskId, date]
      );
      return { ...log, id: existing.rows[0].id };
    }
    await pg.query(
      'INSERT INTO task_target_logs (id, task_id, date, achieved, source, notes, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [log.id, log.task_id, log.date, log.achieved, log.source, log.notes, log.created_at, log.updated_at]
    );
    return log;
  }

  const file = path.join(dataDir, 'tasks', 'target-logs.json');
  const data = { logs: [] };
  try { data.logs = JSON.parse(fs.readFileSync(file, 'utf8')).logs; } catch {}
  
  const existingIdx = data.logs.findIndex(l => l.task_id === taskId && l.date === date);
  if (existingIdx >= 0) {
    data.logs[existingIdx] = { ...data.logs[existingIdx], achieved, source, notes: notes || null, updated_at: ts };
  } else {
    data.logs.push(log);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return log;
}

/**
 * Merge Sales Health daily call counts into task target logs.
 * Higher-wins rule: if Sales Health shows more calls than manual log, use Sales Health count.
 * This function is called after LMS sync updates daily activity data.
 * 
 * @param {string} dataDir - Data directory
 * @param {string} lmsId - LMS person id (from sales_health_daily)
 * @param {string} userId - Studio user id assigned this LMS person
 * @param {string} date - Date in YYYYMMDD format
 * @param {number} salesCalls - Calls count from Sales Health sync
 * @returns {Promise<{merged: number, updated: number}>} - Number of logs merged, and how many were updated
 */
async function mergeSalesHealthData(dataDir, lmsId, userId, date, salesCalls) {
  // Only merge if sales calls > 0 (meaning there were actual calls made)
  if (!salesCalls || salesCalls <= 0) {
    return { merged: 0, updated: 0 };
  }
  
  // Get all tasks assigned to this user that have a target
  const tasks = await listTasks(dataDir, { assignedTo: userId });
  const targetTasks = tasks.filter(t => t.target_count && t.target_unit === 'calls');
  
  if (targetTasks.length === 0) {
    return { merged: 0, updated: 0 };
  }
  
  let merged = 0;
  let updated = 0;
  
  for (const task of targetTasks) {
    const log = await getTargetLog(dataDir, task.id, date);
    const currentAchieved = log ? log.achieved : 0;
    const currentSource = log ? log.source : 'manual';
    
    // Higher-wins rule: Sales Health count wins if it's higher than manual log
    // But only merge if the current log is from 'manual' (user input) and we have no log or sales is higher
    let newAchieved = currentAchieved;
    let newSource = currentSource;
    let shouldUpdate = false;
    
    if (!log) {
      // No existing log - create one with sales data
      newAchieved = salesCalls;
      newSource = 'sales';
      shouldUpdate = true;
    } else if (currentSource === 'manual' && salesCalls > currentAchieved) {
      // Manual log exists but sales count is higher - merge upward
      newAchieved = salesCalls;
      newSource = 'sales';
      shouldUpdate = true;
    }
    
    if (shouldUpdate) {
      await addTargetLog(dataDir, {
        taskId: task.id,
        achieved: newAchieved,
        notes: `Merged from LMS sync`,
        source: newSource
      });
      merged++;
      if (newAchieved > currentAchieved) {
        updated++;
      }
    }
  }
  
  return { merged, updated };
}

/** Get target log for a task on a specific date (defaults to today) */
async function getTargetLog(dataDir, taskId, date = null) {
  const targetDate = date || todayKey();
  
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM task_target_logs WHERE task_id = $1 AND date = $2', [taskId, targetDate]);
    return rows.length ? rows[0] : null;
  }
  
  const file = path.join(dataDir, 'tasks', 'target-logs.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const log = (data.logs || []).find(l => l.task_id === taskId && l.date === targetDate);
    return log || null;
  } catch {
    return null;
  }
}

/** Get all target logs for a task within a date range */
async function getTargetLogs(dataDir, taskId, fromDate, toDate) {
  if (pg.enabled()) {
    const { rows } = await pg.query(
      'SELECT * FROM task_target_logs WHERE task_id = $1 AND date >= $2 AND date <= $3 ORDER BY date',
      [taskId, fromDate, toDate]
    );
    return rows;
  }
  
  const file = path.join(dataDir, 'tasks', 'target-logs.json');
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (data.logs || []).filter(l => l.task_id === taskId && l.date >= fromDate && l.date <= toDate).sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

/** Get today's progress for a task (target_count - achieved) */
async function getTargetProgress(dataDir, taskId) {
  const task = await getTask(dataDir, taskId);
  if (!task || !task.target_count) return null;
  const log = await getTargetLog(dataDir, taskId);
  const todayAchieved = log ? log.achieved : 0;
  return {
    target: task.target_count,
    unit: task.target_unit || 'items',
    achieved: todayAchieved,
    remaining: Math.max(0, task.target_count - todayAchieved),
    percent: Math.round((todayAchieved / task.target_count) * 100)
  };
}

module.exports = {
  TASK_STATUS,
  TASK_PRIORITY,
  ASSIGNMENT_TYPES,
  PENDING_REASONS,
  generateTaskId,
  calcOverdue,
  listTasks,
  getTask,
  createTask,
  updateTask,
  deleteTask,
  addActivity,
  getTaskActivity,
  addComment,
  getTaskComments,
  getMonthlyReport,
  ensureSchema,
  // Target logs
  addTargetLog,
  getTargetLog,
  getTargetLogs,
  getTargetProgress,
  todayKey,
  formatDateKey,
  mergeSalesHealthData,
};