'use strict';
/**
 * Saved decks (Phase 05.1), per user via the docstore (Postgres on Render).
 * Stores the full deck spec so a user can revisit, re-theme, edit and
 * re-download later.
 *
 *   deck/<userId>.json → { records: [DeckRecord] }
 *   DeckRecord = { id, title, topic, audience, tone, theme, deck, warnings,
 *                  outline, createdAt, updatedAt }
 */
const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_RECORDS = 100;

function fileFor(dataDir, userId) {
  const safe = String(userId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!safe) throw new Error('A user is required.');
  return path.join(dataDir, 'deck', `${safe}.json`);
}
function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  return { records: Array.isArray(doc.records) ? doc.records : [] };
}
function write(dataDir, userId, doc) { docstore.writeJson(dataDir, fileFor(dataDir, userId), doc); }

function summary(r) {
  return {
    id: r.id, title: r.title, topic: r.topic, audience: r.audience, theme: r.theme,
    slideCount: (r.deck && r.deck.slides ? r.deck.slides.length : 0),
    warnings: (r.warnings || []).length, createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

function list(dataDir, userId) {
  return read(dataDir, userId).records.map(summary).sort((a, b) => b.createdAt - a.createdAt);
}
function get(dataDir, userId, id) {
  return read(dataDir, userId).records.find((r) => r.id === id) || null;
}

function save(dataDir, userId, { title, topic, audience, tone, theme, deck, warnings = [], outline = [] }) {
  const doc = read(dataDir, userId);
  const now = Date.now();
  const rec = {
    id: `deck-${crypto.randomUUID().slice(0, 10)}`,
    title: String(title || (deck && deck.title) || 'Untitled deck').slice(0, 160),
    topic: String(topic || '').slice(0, 400),
    audience: String(audience || '').slice(0, 200),
    tone: String(tone || '').slice(0, 120),
    theme: String(theme || (deck && deck.theme) || '').slice(0, 40),
    deck: deck || { title: 'Untitled deck', slides: [] },
    warnings: Array.isArray(warnings) ? warnings.slice(0, 40) : [],
    outline: Array.isArray(outline) ? outline.slice(0, 80) : [],
    createdAt: now,
    updatedAt: now,
  };
  doc.records.push(rec);
  if (doc.records.length > MAX_RECORDS) {
    doc.records.sort((a, b) => b.createdAt - a.createdAt);
    doc.records = doc.records.slice(0, MAX_RECORDS);
  }
  write(dataDir, userId, doc);
  return rec;
}

/** Replace the deck spec and/or theme of a saved record. */
function update(dataDir, userId, id, patch = {}) {
  const doc = read(dataDir, userId);
  const r = doc.records.find((x) => x.id === id);
  if (!r) return null;
  if (patch.deck && typeof patch.deck === 'object' && Array.isArray(patch.deck.slides)) r.deck = patch.deck;
  if (typeof patch.theme === 'string' && patch.theme) { r.theme = patch.theme.slice(0, 40); if (r.deck) r.deck.theme = r.theme; }
  if (typeof patch.title === 'string' && patch.title) { r.title = patch.title.slice(0, 160); if (r.deck) r.deck.title = r.title; }
  if (Array.isArray(patch.outline)) r.outline = patch.outline.slice(0, 80);
  if (Array.isArray(patch.warnings)) r.warnings = patch.warnings.slice(0, 40);
  r.updatedAt = Date.now();
  write(dataDir, userId, doc);
  return r;
}

function remove(dataDir, userId, id) {
  const doc = read(dataDir, userId);
  const before = doc.records.length;
  doc.records = doc.records.filter((r) => r.id !== id);
  write(dataDir, userId, doc);
  return doc.records.length < before;
}

module.exports = { list, get, save, update, remove, read, MAX_RECORDS };
