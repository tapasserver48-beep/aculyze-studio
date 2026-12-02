/**
 * Langfuse observability — the provider instrumentation that traces every
 * model call (chat + all AI employees) when enabled, and is a zero-overhead
 * no-op when disabled.
 * Run with: node test/observability.test.js
 */
const assert = require('assert');
const { createObservability } = require('../src/services/observability/langfuse');
const usage = require('../src/services/ai/usage');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/** Minimal stand-in for the Langfuse client that records what it was told. */
function fakeClient() {
  const traces = [];
  return {
    traces,
    flushed: 0,
    trace(t) { const generations = []; traces.push({ ...t, generations }); return { generation: (g) => generations.push(g) }; },
    flushAsync() { this.flushed++; return Promise.resolve(); },
    shutdownAsync() { return Promise.resolve(); },
  };
}

function fakeProvider() {
  return {
    name: 'fake',
    isConfigured: true,
    seenOpts: null,
    async sendMessage(opts) {
      this.seenOpts = opts;
      if ((opts.messages[0] || {}).content === 'boom') throw new Error('kaboom');
      return { content: 'hello back', model: 'm1', provider: 'nvidia' };
    },
    async streamMessage(opts) {
      this.seenOpts = opts;
      if (opts.onToken) opts.onToken('h');
      return { content: 'streamed out', model: 'm2', provider: 'fallback', fallback: true };
    },
    getModels() { return ['x']; },
  };
}

function enabled() {
  const o = createObservability({}); // starts disabled (no keys)
  o.client = fakeClient(); // simulate a configured client
  return o;
}

(async () => {
  console.log('disabled');
  await test('instrument() returns the provider untouched when tracing is off', () => {
    const o = createObservability({});
    assert.strictEqual(o.configured, false);
    const p = fakeProvider();
    assert.strictEqual(o.instrument(p), p, 'same object — no proxy, no overhead');
  });

  console.log('enabled');
  await test('traces a successful call; strips _trace before the provider sees it', async () => {
    const o = enabled();
    const p = fakeProvider();
    const w = o.instrument(p);
    assert.notStrictEqual(w, p, 'returns a wrapper');
    const r = await w.sendMessage({
      messages: [{ role: 'user', content: 'hello' }], model: 'm', temperature: 0.5, max_tokens: 100,
      _trace: { sessionId: 's1', source: 'emp:research-analyst' },
    });
    assert.strictEqual(r.content, 'hello back');
    assert.strictEqual('_trace' in p.seenOpts, false, '_trace never reaches the model API');
    assert.strictEqual(p.seenOpts.model, 'm');
    const tr = o.client.traces[0];
    assert.strictEqual(tr.name, 'ai:emp:research-analyst');
    assert.strictEqual(tr.sessionId, 's1');
    assert.strictEqual(tr.output, 'hello back');
    assert.strictEqual(tr.metadata.provider, 'nvidia');
    assert.strictEqual(tr.metadata.streamed, false);
    assert.strictEqual(tr.generations[0].level, 'DEFAULT');
    assert.ok(tr.generations[0].usage.input > 0 && tr.generations[0].usage.unit === 'TOKENS');
    assert.ok(o.client.flushed >= 1);
  });

  await test('error path still throws, and is traced at ERROR level', async () => {
    const o = enabled();
    const w = o.instrument(fakeProvider());
    await assert.rejects(() => w.sendMessage({ messages: [{ role: 'user', content: 'boom' }] }), /kaboom/);
    const tr = o.client.traces[0];
    assert.strictEqual(tr.metadata.error, 'kaboom');
    assert.strictEqual(tr.generations[0].level, 'ERROR');
  });

  await test('falls back to usage.currentSource() when no _trace.source is given', async () => {
    const o = enabled();
    const w = o.instrument(fakeProvider());
    await usage.withSource('sales', () => w.sendMessage({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.strictEqual(o.client.traces[0].name, 'ai:sales');
  });

  await test('streamMessage is traced as streamed + records fallback', async () => {
    const o = enabled();
    const w = o.instrument(fakeProvider());
    const tokens = [];
    const r = await w.streamMessage({ messages: [{ role: 'user', content: 'go' }], onToken: (t) => tokens.push(t) });
    assert.strictEqual(r.content, 'streamed out');
    assert.deepStrictEqual(tokens, ['h'], 'onToken still flows through');
    const tr = o.client.traces[0];
    assert.strictEqual(tr.metadata.streamed, true);
    assert.strictEqual(tr.metadata.fellBack, true);
  });

  await test('non-wrapped methods pass through', () => {
    const o = enabled();
    const w = o.instrument(fakeProvider());
    assert.deepStrictEqual(w.getModels(), ['x']);
    assert.strictEqual(w.isConfigured, true);
  });

  await test('a broken client never breaks the model call', async () => {
    const o = createObservability({});
    o.client = { trace() { throw new Error('langfuse down'); }, flushAsync() { return Promise.resolve(); } };
    const w = o.instrument(fakeProvider());
    const r = await w.sendMessage({ messages: [{ role: 'user', content: 'hello' }] });
    assert.strictEqual(r.content, 'hello back', 'model result returned despite tracing failure');
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
