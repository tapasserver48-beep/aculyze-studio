/**
 * Stage 3b-2 (plan: docs/plan-lead-engine.md, W4 rule 7): phones of businesses already in the
 * Customer Inbox or the deals pipeline. At every give-out — distribute, take, hand-out, and the
 * nightly re-give in 3b-3 — a lead whose phone matches one of these is skipped ("already
 * exists"). A person's own hand-search results are not affected.
 *
 * The set is: contacts with a deal in an open stage, plus every Inbox conversation's contact
 * (the conversation's own phone and the contact it is linked to). Postgres reads the tables;
 * without DATABASE_URL the same records live in data/customer/*.json.
 */
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');
const { phoneKey } = require('./service');

/** Phone keys of the businesses already in the Inbox or the pipeline. */
async function pipelineKeys(dataDir) {
  const keys = new Set();
  const add = (phone) => { const k = phoneKey(phone); if (k) keys.add(k); };
  try {
    if (pg.enabled()) {
      const open = await pg.query(
        `SELECT c.phone FROM crm_deals d
           JOIN crm_pipeline_stages s ON s.id = d.stage_id
           JOIN crm_contacts c ON c.id = d.contact_id
          WHERE s.kind = 'open'`);
      for (const r of open.rows) add(r.phone);
      const convs = await pg.query('SELECT contact_phone, contact_id FROM customer_conversations');
      for (const r of convs.rows) {
        add(r.contact_phone);
        if (r.contact_id) {
          const c = (await pg.query('SELECT phone FROM crm_contacts WHERE id = $1', [r.contact_id])).rows[0];
          if (c) add(c.phone);
        }
      }
    } else {
      const read = (name) => {
        try { return JSON.parse(fs.readFileSync(path.join(dataDir || '.', 'data', 'customer', `${name}.json`), 'utf8')).items || []; }
        catch { return []; } // no file yet: nothing to compare with
      };
      const byId = new Map(read('crm_contacts').map((c) => [c.id, c]));
      const openStages = new Set(read('crm_pipeline_stages').filter((s) => s.kind === 'open').map((s) => s.id));
      for (const d of read('crm_deals')) {
        if (!openStages.has(d.stage_id) || !d.contact_id) continue;
        const c = byId.get(d.contact_id);
        if (c) add(c.phone);
      }
      for (const cv of read('customer_conversations')) {
        add(cv.contact_phone);
        if (cv.contact_id) { const c = byId.get(cv.contact_id); if (c) add(c.phone); }
      }
    }
  } catch { /* a table we don't have yet: nothing to compare with */ }
  return keys;
}

module.exports = { pipelineKeys };
