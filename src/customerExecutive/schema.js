/**
 * Customer Executive tables: ONE definition per table (Phase 04.4 fix).
 *
 * Before: store.js created an older design of most tables first (chatbots with
 * config/status, leads with a single `fields` column, knowledge with `content`,
 * conversations with created_at), and each module's own CREATE TABLE IF NOT
 * EXISTS was then skipped. On Postgres every chatbot, lead, conversation and
 * knowledge insert failed. leads.conversation was also TEXT[] while the code
 * writes JSON text.
 *
 * Now: tables are created here with the columns the code uses, and tables that
 * already exist in the old design are repaired in place (no data dropped):
 *   - missing columns are added
 *   - NOT NULL is removed from old columns the code doesn't write
 *   - leads.conversation is converted from TEXT[] to JSONB
 */

const pg = require('../db/pg');

const TABLES = [
  {
    name: 'customer_workspaces',
    columns: {
      id: 'TEXT PRIMARY KEY',
      creator_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      status: "TEXT NOT NULL DEFAULT 'ACTIVE'",
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
    },
    indexes: [],
  },
  {
    name: 'customer_knowledge',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL REFERENCES customer_workspaces(id) ON DELETE CASCADE',
      source_url: 'TEXT NOT NULL',
      content_content: 'TEXT',
      content_headings: 'JSONB',
      content_links: 'JSONB',
      contact_emails: 'JSONB',
      contact_phones: 'JSONB',
      content_type: 'TEXT',
      extracted_at: 'BIGINT NOT NULL',
      version: 'INTEGER NOT NULL DEFAULT 1',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_knowledge_workspace_idx ON customer_knowledge (workspace_id)',
      'CREATE INDEX IF NOT EXISTS customer_knowledge_source_idx ON customer_knowledge (workspace_id, source_url)',
    ],
  },
  {
    name: 'customer_chatbots',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL REFERENCES customer_workspaces(id) ON DELETE CASCADE',
      name: 'TEXT NOT NULL',
      description: 'TEXT',
      instructions: 'TEXT',
      knowledge_ids: 'JSONB',
      state: "TEXT NOT NULL DEFAULT 'draft'",
      publish_key: 'TEXT',
      approved_by: 'TEXT',
      approved_at: 'BIGINT',
      published_at: 'BIGINT',
      visitor_count: 'BIGINT DEFAULT 0',
      last_used_at: 'BIGINT',
      created_by: 'TEXT',
      // Customer Inbox stage B: answer automatically, and hand over after N AI replies.
      auto_reply: 'BOOLEAN DEFAULT true',
      reply_cap: 'INTEGER DEFAULT 8',
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_chatbots_workspace_idx ON customer_chatbots (workspace_id)',
      'CREATE INDEX IF NOT EXISTS customer_chatbots_state_idx ON customer_chatbots (state)',
      'CREATE INDEX IF NOT EXISTS customer_chatbots_publish_key_idx ON customer_chatbots (publish_key)',
    ],
  },
  {
    name: 'customer_leads',
    columns: {
      id: 'TEXT PRIMARY KEY',
      chatbot_id: 'TEXT NOT NULL REFERENCES customer_chatbots(id) ON DELETE CASCADE',
      email: 'TEXT',
      name: 'TEXT',
      phone: 'TEXT',
      company: 'TEXT',
      conversation: 'JSONB',
      consent: 'BOOLEAN NOT NULL DEFAULT false',
      consent_text_hash: 'TEXT',
      source_url: 'TEXT',
      user_agent: 'TEXT',
      ip_address: 'TEXT',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_leads_chatbot_idx ON customer_leads (chatbot_id)',
      'CREATE INDEX IF NOT EXISTS customer_leads_email_idx ON customer_leads (email)',
      'CREATE INDEX IF NOT EXISTS customer_leads_created_idx ON customer_leads (created_at DESC)',
    ],
  },
  {
    name: 'customer_crawl_jobs',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL REFERENCES customer_workspaces(id) ON DELETE CASCADE',
      target_url: 'TEXT NOT NULL',
      status: "TEXT NOT NULL DEFAULT 'PENDING'",
      pages_queued: 'INTEGER DEFAULT 0',
      pages_completed: 'INTEGER DEFAULT 0',
      content: 'JSONB',
      error_message: 'TEXT',
      started_at: 'BIGINT',
      completed_at: 'BIGINT',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_crawl_jobs_workspace_idx ON customer_crawl_jobs (workspace_id)',
    ],
  },
  {
    name: 'customer_conversations',
    columns: {
      id: 'TEXT PRIMARY KEY',
      chatbot_id: 'TEXT NOT NULL REFERENCES customer_chatbots(id) ON DELETE CASCADE',
      publish_key: 'TEXT',
      visitor_id: 'TEXT',
      started_at: 'BIGINT',
      last_activity: 'BIGINT',
      // Customer Inbox (Phase 05.2 A) — the staff-facing queue.
      channel: "TEXT DEFAULT 'web'",
      status: "TEXT DEFAULT 'open'",
      assigned_to: 'TEXT',
      ai_paused: 'BOOLEAN DEFAULT false',
      unread_count: 'INTEGER DEFAULT 0',
      last_inbound_at: 'BIGINT',
      last_reply_at: 'BIGINT',
      last_message_text: 'TEXT',
      contact_name: 'TEXT',
      contact_email: 'TEXT',
      contact_phone: 'TEXT',
      visitor_token_hash: 'TEXT',
      // Stage B: AI replies so far, and why the AI handed this chat to a person.
      ai_reply_count: 'INTEGER DEFAULT 0',
      handoff_reason: 'TEXT',
      // Stage C: the CRM contact this chat belongs to.
      contact_id: 'TEXT',
      // Stage D: WhatsApp chats — which connected number, and the customer's WhatsApp id (digits).
      wa_account_id: 'TEXT',
      external_user_id: 'TEXT',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_conversations_chatbot_idx ON customer_conversations (chatbot_id)',
      'CREATE INDEX IF NOT EXISTS customer_conversations_assigned_idx ON customer_conversations (assigned_to)',
      'CREATE INDEX IF NOT EXISTS customer_conversations_wa_idx ON customer_conversations (wa_account_id, external_user_id)',
    ],
  },
  {
    name: 'customer_messages',
    columns: {
      id: 'TEXT PRIMARY KEY',
      conversation_id: 'TEXT NOT NULL REFERENCES customer_conversations(id) ON DELETE CASCADE',
      role: 'TEXT NOT NULL',
      content: 'TEXT NOT NULL',
      source_refs: 'JSONB',
      tokens: 'INTEGER',
      created_at: 'BIGINT NOT NULL',
      // role: 'user' (customer) | 'assistant' (AI) | 'agent' (human staff) | 'note' (internal, never sent)
      sender_id: 'TEXT',
      sender_name: 'TEXT',
      // Stage D (WhatsApp): Meta's message id (wamid), delivery ticks, media.
      external_id: 'TEXT',
      status: 'TEXT', // sent | delivered | read | failed (outbound WhatsApp only)
      kind: 'TEXT', // text | image | document | audio | video | sticker | location | template | unsupported
      media: 'JSONB', // { id, mime, filename, caption } — the file itself stays at Meta
      error_text: 'TEXT',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS customer_messages_conversation_idx ON customer_messages (conversation_id)',
      'CREATE UNIQUE INDEX IF NOT EXISTS customer_messages_external_idx ON customer_messages (external_id)',
    ],
  },
  // ---- Customer Inbox stage C: contacts, tags, quick replies (per workspace) ----
  {
    name: 'crm_contacts',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      name: 'TEXT',
      email: 'TEXT',
      phone: 'TEXT',
      company: 'TEXT',
      notes: 'TEXT',
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
      // Stage E: WhatsApp marketing consent — 'in' | 'out' | null (never asked).
      wa_opt_in: 'TEXT',
      wa_opt_in_at: 'BIGINT',
      wa_opt_in_source: 'TEXT',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS crm_contacts_ws_idx ON crm_contacts (workspace_id)',
      'CREATE INDEX IF NOT EXISTS crm_contacts_email_idx ON crm_contacts (workspace_id, email)',
      'CREATE INDEX IF NOT EXISTS crm_contacts_phone_idx ON crm_contacts (workspace_id, phone)',
    ],
  },
  {
    name: 'crm_tags',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      color: 'TEXT',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE INDEX IF NOT EXISTS crm_tags_ws_idx ON crm_tags (workspace_id)'],
  },
  {
    name: 'crm_contact_tags',
    columns: {
      contact_id: 'TEXT NOT NULL',
      tag_id: 'TEXT NOT NULL',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE UNIQUE INDEX IF NOT EXISTS crm_contact_tags_pk ON crm_contact_tags (contact_id, tag_id)',
      'CREATE INDEX IF NOT EXISTS crm_contact_tags_tag_idx ON crm_contact_tags (tag_id)',
    ],
  },
  {
    name: 'crm_quick_replies',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      shortcut: 'TEXT NOT NULL',
      body: 'TEXT NOT NULL',
      created_by: 'TEXT',
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE INDEX IF NOT EXISTS crm_quick_replies_ws_idx ON crm_quick_replies (workspace_id)'],
  },
  // ---- Customer Inbox stage D: WhatsApp (Meta Cloud API) ----
  {
    name: 'wa_accounts',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      chatbot_id: 'TEXT NOT NULL', // whose knowledge + reply settings answer this number
      phone_number_id: 'TEXT NOT NULL',
      waba_id: 'TEXT',
      display_phone: 'TEXT',
      verified_name: 'TEXT',
      token_enc: 'TEXT NOT NULL', // AES-256-GCM (integrations key); never sent to the browser
      created_by: 'TEXT',
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
      last_webhook_at: 'BIGINT',
      templates_synced_at: 'BIGINT',
    },
    indexes: [
      'CREATE UNIQUE INDEX IF NOT EXISTS wa_accounts_phone_idx ON wa_accounts (phone_number_id)',
      'CREATE UNIQUE INDEX IF NOT EXISTS wa_accounts_ws_idx ON wa_accounts (workspace_id)',
    ],
  },
  {
    name: 'wa_templates',
    columns: {
      id: 'TEXT PRIMARY KEY',
      account_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      language: 'TEXT NOT NULL',
      category: 'TEXT',
      status: 'TEXT',
      body: 'TEXT', // body text with {{1}}… placeholders
      components: 'JSONB',
      synced_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE UNIQUE INDEX IF NOT EXISTS wa_templates_key_idx ON wa_templates (account_id, name, language)'],
  },
  // ---- Customer Inbox stage E: broadcasts (approved template → opted-in contacts by tag) ----
  {
    name: 'crm_broadcasts',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      account_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      template_id: 'TEXT',
      template_name: 'TEXT NOT NULL',
      language: 'TEXT NOT NULL',
      body: 'TEXT',
      var_map: 'JSONB', // [{ source: 'first_name'|'name'|'company'|'text', text }]
      tag_ids: 'JSONB', // [] = every opted-in contact
      status: "TEXT NOT NULL DEFAULT 'scheduled'", // scheduled | sending | done | cancelled | failed
      scheduled_at: 'BIGINT NOT NULL',
      started_at: 'BIGINT',
      finished_at: 'BIGINT',
      error_text: 'TEXT',
      created_by: 'TEXT',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE INDEX IF NOT EXISTS crm_broadcasts_ws_idx ON crm_broadcasts (workspace_id)'],
  },
  {
    name: 'crm_broadcast_recipients',
    columns: {
      id: 'TEXT PRIMARY KEY',
      broadcast_id: 'TEXT NOT NULL',
      contact_id: 'TEXT NOT NULL',
      phone: 'TEXT NOT NULL', // digits, as WhatsApp wants it
      name: 'TEXT',
      params: 'JSONB',
      status: "TEXT NOT NULL DEFAULT 'queued'", // queued | sent | delivered | read | replied | failed | skipped
      external_id: 'TEXT',
      error_text: 'TEXT',
      sent_at: 'BIGINT',
      updated_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS crm_broadcast_recipients_b_idx ON crm_broadcast_recipients (broadcast_id)',
      'CREATE UNIQUE INDEX IF NOT EXISTS crm_broadcast_recipients_ext_idx ON crm_broadcast_recipients (external_id)',
      'CREATE INDEX IF NOT EXISTS crm_broadcast_recipients_phone_idx ON crm_broadcast_recipients (phone)',
    ],
  },
  // Customer Inbox stage F — deals pipeline (Phase 05.2 F).
  {
    name: 'crm_pipelines',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      currency: "TEXT NOT NULL DEFAULT 'INR'", // default for new deals
      position: 'INTEGER NOT NULL DEFAULT 0',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE INDEX IF NOT EXISTS crm_pipelines_ws_idx ON crm_pipelines (workspace_id)'],
  },
  {
    name: 'crm_pipeline_stages',
    columns: {
      id: 'TEXT PRIMARY KEY',
      pipeline_id: 'TEXT NOT NULL',
      name: 'TEXT NOT NULL',
      kind: "TEXT NOT NULL DEFAULT 'open'", // open | won | lost
      position: 'INTEGER NOT NULL DEFAULT 0',
      created_at: 'BIGINT NOT NULL',
    },
    indexes: ['CREATE INDEX IF NOT EXISTS crm_pipeline_stages_p_idx ON crm_pipeline_stages (pipeline_id)'],
  },
  {
    name: 'crm_deals',
    columns: {
      id: 'TEXT PRIMARY KEY',
      workspace_id: 'TEXT NOT NULL',
      pipeline_id: 'TEXT NOT NULL',
      stage_id: 'TEXT NOT NULL',
      title: 'TEXT NOT NULL',
      value_cents: 'BIGINT', // value × 100, null = not known yet
      currency: 'TEXT',
      expected_close: 'TEXT', // YYYY-MM-DD
      contact_id: 'TEXT',
      conversation_id: 'TEXT',
      owner_id: 'TEXT',
      notes: 'TEXT',
      position: 'INTEGER NOT NULL DEFAULT 0', // order inside its stage
      closed_at: 'BIGINT', // set while in a won/lost stage
      created_by: 'TEXT',
      created_at: 'BIGINT NOT NULL',
      updated_at: 'BIGINT NOT NULL',
    },
    indexes: [
      'CREATE INDEX IF NOT EXISTS crm_deals_ws_idx ON crm_deals (workspace_id)',
      'CREATE INDEX IF NOT EXISTS crm_deals_stage_idx ON crm_deals (stage_id)',
      'CREATE INDEX IF NOT EXISTS crm_deals_contact_idx ON crm_deals (contact_id)',
      'CREATE INDEX IF NOT EXISTS crm_deals_conv_idx ON crm_deals (conversation_id)',
    ],
  },
];

/** Column type without constraints, for ALTER TABLE ADD COLUMN on an existing table. */
function bareType(def) {
  return def
    .replace(/\s+PRIMARY KEY/i, '')
    .replace(/\s+REFERENCES[\s\S]*$/i, '')
    .replace(/\s+NOT NULL/i, '');
}

async function existingColumns(table) {
  const { rows } = await pg.query(
    `SELECT column_name, is_nullable, data_type FROM information_schema.columns WHERE table_name = $1`,
    [table]
  );
  return rows;
}

async function tableExists(table) {
  try {
    await pg.query(`SELECT 1 FROM ${table} LIMIT 1`);
    return true;
  } catch {
    return false;
  }
}

/** Bring an existing table up to the current design without dropping data. */
async function repair(t, log) {
  let cols;
  try { cols = await existingColumns(t.name); } catch { return; } // no information_schema (tests)
  if (!cols || !cols.length) return;
  const have = new Map(cols.map((c) => [c.column_name, c]));
  for (const [col, def] of Object.entries(t.columns)) {
    if (!have.has(col)) {
      await pg.query(`ALTER TABLE ${t.name} ADD COLUMN ${col} ${bareType(def)}`);
      log.push(`${t.name}: added ${col}`);
    }
  }
  for (const c of cols) {
    // Required in the old design but optional now (or unknown to the code):
    // e.g. publish_key, which a WhatsApp chat (05.2 D) doesn't have.
    const want = t.columns[c.column_name];
    if (c.is_nullable === 'NO' && (!want || !/NOT NULL|PRIMARY KEY/i.test(want))) {
      await pg.query(`ALTER TABLE ${t.name} ALTER COLUMN ${c.column_name} DROP NOT NULL`);
      log.push(`${t.name}: ${c.column_name} no longer required`);
    }
  }
  const conv = have.get('conversation');
  if (t.name === 'customer_leads' && conv && /ARRAY/i.test(conv.data_type)) {
    await pg.query('ALTER TABLE customer_leads ALTER COLUMN conversation TYPE JSONB USING to_jsonb(conversation)');
    log.push('customer_leads: conversation converted to JSONB');
  }
  const sourceUrl = have.get('source_url');
  if (t.name === 'customer_leads' && sourceUrl && sourceUrl.is_nullable === 'NO') {
    await pg.query('ALTER TABLE customer_leads ALTER COLUMN source_url DROP NOT NULL');
  }
}

let ready = null;

/** Create / repair every Customer Executive table, once per process. */
function ensureAll() {
  if (!pg.enabled()) return Promise.resolve({ mode: 'files' });
  if (!ready) {
    ready = (async () => {
      const log = [];
      for (const t of TABLES) {
        if (await tableExists(t.name)) {
          await repair(t, log);
        } else {
          const cols = Object.entries(t.columns).map(([c, d]) => `${c} ${d}`).join(',\n  ');
          await pg.query(`CREATE TABLE ${t.name} (\n  ${cols}\n)`);
        }
        for (const ix of t.indexes) {
          try { await pg.query(ix); } catch { /* index exists in another shape */ }
        }
      }
      if (log.length) console.log(`[customer] schema repaired: ${log.join('; ')}`);
      return { mode: 'postgres', repaired: log };
    })().catch((err) => {
      ready = null; // retry on next call
      console.error('[customer] schema setup failed:', err.message);
      throw err;
    });
  }
  return ready;
}

module.exports = { ensureAll, TABLES };
