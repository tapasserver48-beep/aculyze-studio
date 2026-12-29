const path = require('path');
const docstore = require('./db/docstore');

const fileOf = (dataDir) => path.join(dataDir, 'sales', 'recommendations.json');
const VALID_STATUS = new Set(['open', 'dismissed', 'handled', 'task_created']);

function read(dataDir) {
  const doc = docstore.readJson(dataDir, fileOf(dataDir), { items: [] });
  return { items: Array.isArray(doc.items) ? doc.items : [] };
}

function get(dataDir, id) {
  return read(dataDir).items.find((item) => item.id === String(id)) || { id: String(id), status: 'open' };
}

function update(dataDir, id, changes = {}) {
  const doc = read(dataDir);
  const key = String(id);
  const old = doc.items.find((item) => item.id === key) || { id: key, status: 'open' };
  const status = changes.status === undefined ? old.status : String(changes.status);
  if (!VALID_STATUS.has(status)) throw new Error('Invalid recommendation status.');
  const next = {
    ...old,
    ...changes,
    id: key,
    status,
    updatedAt: Date.now(),
  };
  const index = doc.items.findIndex((item) => item.id === key);
  if (index === -1) doc.items.push(next); else doc.items[index] = next;
  doc.items = doc.items.slice(-2000);
  docstore.writeJson(dataDir, fileOf(dataDir), doc);
  return next;
}

module.exports = { get, update };
