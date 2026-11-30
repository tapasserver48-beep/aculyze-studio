/**
 * Agent controls (Phase 04.6): pause switches and daily token limits for the
 * AI employees, stored through the docstore (Postgres on Render) so they
 * survive restarts. Checked before any AI run starts.
 *
 *   agent-controls.json → {
 *     paused: boolean,                              // global stop switch
 *     agents: { [employeeId]: { paused, dailyTokenLimit } }
 *   }
 */

const path = require('path');
const docstore = require('../db/docstore');
const usage = require('../services/ai/usage');

const FILE = (dataDir) => path.join(dataDir, 'agent-controls.json');

function read(dataDir) {
  const doc = docstore.readJson(dataDir, FILE(dataDir), null) || {};
  return { paused: !!doc.paused, agents: (doc.agents && typeof doc.agents === 'object') ? doc.agents : {} };
}
function write(dataDir, doc) { docstore.writeJson(dataDir, FILE(dataDir), doc); }

function agentConfig(dataDir, employeeId) {
  const a = read(dataDir).agents[employeeId] || {};
  return { paused: !!a.paused, dailyTokenLimit: Number.isFinite(Number(a.dailyTokenLimit)) && Number(a.dailyTokenLimit) > 0 ? Math.round(Number(a.dailyTokenLimit)) : null };
}

function setGlobalPause(dataDir, paused) {
  const doc = read(dataDir);
  doc.paused = !!paused;
  write(dataDir, doc);
  return { paused: doc.paused };
}

function setAgent(dataDir, employeeId, { paused, dailyTokenLimit } = {}) {
  const doc = read(dataDir);
  const cur = doc.agents[employeeId] || {};
  if (typeof paused === 'boolean') cur.paused = paused;
  if (dailyTokenLimit === null || dailyTokenLimit === '' || dailyTokenLimit === 0) cur.dailyTokenLimit = null;
  else if (dailyTokenLimit !== undefined) {
    const n = Number(dailyTokenLimit);
    if (Number.isFinite(n) && n > 0) cur.dailyTokenLimit = Math.round(n);
  }
  doc.agents[employeeId] = cur;
  write(dataDir, doc);
  return agentConfig(dataDir, employeeId);
}

/**
 * May this AI employee run right now?
 * @param {{ id, employee_code, name }} employee
 * @returns {{ allowed: boolean, reason?: string, code?: string }}
 */
function canRun(dataDir, employee) {
  if (!employee) return { allowed: false, reason: 'Unknown employee.', code: 'invalid' };
  const doc = read(dataDir);
  if (doc.paused) return { allowed: false, reason: 'All AI employees are paused by an administrator.', code: 'global_paused' };
  const cfg = agentConfig(dataDir, employee.id);
  if (cfg.paused) return { allowed: false, reason: `${employee.name || 'This AI employee'} is paused.`, code: 'agent_paused' };
  if (cfg.dailyTokenLimit) {
    const used = usage.todayTokensFor(employee.employee_code);
    if (used >= cfg.dailyTokenLimit) return { allowed: false, reason: `${employee.name || 'This AI employee'} has reached today's token limit (${cfg.dailyTokenLimit.toLocaleString()}).`, code: 'limit_reached' };
  }
  return { allowed: true };
}

module.exports = { read, write, agentConfig, setGlobalPause, setAgent, canRun };
