/**
 * Langfuse observability for Zara AI.
 *
 * Traces every chat request (input messages, model output, latency, model,
 * provider, sampling params) so generations can be inspected, debugged and
 * evaluated in Langfuse — Cloud or self-hosted.
 *
 * Strictly optional: when LANGFUSE_ENABLED is not "true" (or keys are
 * missing) every method is a silent no-op and chat works with zero overhead.
 * Tracing failures are swallowed — observability must never break chat.
 *
 * Enable by setting these env vars (Render dashboard or .env):
 *   LANGFUSE_ENABLED=true
 *   LANGFUSE_PUBLIC_KEY=pk-lf-...
 *   LANGFUSE_SECRET_KEY=sk-lf-...
 *   LANGFUSE_BASE_URL=https://cloud.langfuse.com   (or your self-hosted URL)
 * Keys come from your Langfuse project settings. With this on, instrument()
 * (wired at the router in server.js) traces every model call from every
 * feature, grouped by AI employee via usage.currentSource().
 */
const { Langfuse } = require('langfuse');

class LangfuseObservability {
  constructor(env = process.env) {
    this.enabled = String(env.LANGFUSE_ENABLED || 'false').toLowerCase() === 'true';
    this.client = null;
    if (this.enabled && env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY) {
      try {
        this.client = new Langfuse({
          publicKey: env.LANGFUSE_PUBLIC_KEY,
          secretKey: env.LANGFUSE_SECRET_KEY,
          baseUrl: env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com',
          flushAt: 1, // send traces immediately; chat volume is low
        });
      } catch {
        this.client = null;
      }
    }
  }

  get configured() {
    return !!this.client;
  }

  status() {
    // Safe for /api/config — never includes keys.
    return { enabled: this.enabled, configured: this.configured };
  }

  /**
   * Trace one completed chat turn. Fire-and-forget from the API route.
   * @param {{ conversationId?: string, model?: string, provider?: string,
   *   messages: Array, output?: string, temperature?: number, maxTokens?: number,
   *   streamed?: boolean, latencyMs?: number, error?: string }} t
   */
  async traceChat(t = {}) {
    if (!this.client) return;
    try {
      const inputText = (t.messages || []).map((m) => `${m.role}: ${m.content}`).join('\n');
      const trace = this.client.trace({
        name: 'zara-chat',
        sessionId: t.conversationId || undefined,
        input: inputText.slice(0, 20000),
        output: (t.output || '').slice(0, 20000),
        metadata: {
          provider: t.provider || 'lmstudio',
          model: t.model || '',
          temperature: t.temperature,
          maxTokens: t.maxTokens,
          streamed: !!t.streamed,
          latencyMs: t.latencyMs,
          promptChars: inputText.length,
          completionChars: (t.output || '').length,
          error: t.error || null,
        },
      });
      trace.generation({
        name: 'llm-response',
        model: t.model || 'unknown',
        input: (t.messages || []).map((m) => ({ role: m.role, content: String(m.content).slice(0, 8000) })),
        output: (t.output || '').slice(0, 20000),
        metadata: { provider: t.provider || 'lmstudio', latencyMs: t.latencyMs },
        level: t.error ? 'ERROR' : 'DEFAULT',
        statusMessage: t.error || undefined,
      });
      await this.client.flushAsync();
    } catch {
      // never break chat for observability
    }
  }

  /**
   * Wrap an AIProvider so EVERY sendMessage/streamMessage — from any feature
   * (the 7 AI employees, research, SDR, memory, chat…) — is traced, tagged with
   * the feature from usage.currentSource(). One wrap at the router gives total
   * coverage with no per-feature edits. Returns the provider unchanged when
   * tracing is off, so there is zero overhead in the common case.
   *
   * Callers may pass `_trace: { sessionId, userId, source }` in the options to
   * group related calls (e.g. a chat conversation); it is stripped before the
   * request reaches the model API.
   */
  instrument(provider) {
    if (!this.client || !provider) return provider;
    const self = this;
    const wrap = (fnName) => {
      const orig = provider[fnName];
      if (typeof orig !== 'function') return null;
      return function instrumented(opts = {}) {
        const started = Date.now();
        let trace = null;
        let callOpts = opts;
        if (opts && opts._trace) { trace = opts._trace; callOpts = { ...opts }; delete callOpts._trace; }
        let result;
        try {
          result = orig.call(provider, callOpts);
        } catch (err) { // synchronous throw
          self._traceGeneration({ fnName, opts: callOpts, trace, started, error: err });
          throw err;
        }
        if (result && typeof result.then === 'function') {
          return result.then(
            (r) => { self._traceGeneration({ fnName, opts: callOpts, trace, started, result: r }); return r; },
            (err) => { self._traceGeneration({ fnName, opts: callOpts, trace, started, error: err }); throw err; },
          );
        }
        self._traceGeneration({ fnName, opts: callOpts, trace, started, result });
        return result;
      };
    };
    const send = wrap('sendMessage');
    const stream = wrap('streamMessage');
    return new Proxy(provider, {
      get(target, prop, receiver) {
        if (prop === 'sendMessage' && send) return send;
        if (prop === 'streamMessage' && stream) return stream;
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  /** Record one model call as a Langfuse trace + generation. Never throws. */
  _traceGeneration({ fnName, opts = {}, trace = null, result = null, started = Date.now(), error = null }) {
    if (!this.client) return;
    try {
      let source = (trace && trace.source) || '';
      if (!source) { try { source = require('../ai/usage').currentSource() || ''; } catch { /* ignore */ } }
      source = source || 'unknown';
      const messages = Array.isArray(opts.messages) ? opts.messages : [];
      const asText = (c) => (typeof c === 'string' ? c : JSON.stringify(c));
      const inputText = messages.map((m) => `${m.role}: ${asText(m.content)}`).join('\n');
      const output = error ? '' : String((result && result.content) || '');
      const model = (result && result.model) || opts.model || 'unknown';
      const errMsg = error ? String(error.message || error).slice(0, 300) : null;
      const t = this.client.trace({
        name: `ai:${source}`,
        sessionId: (trace && trace.sessionId) || undefined,
        userId: (trace && trace.userId) || undefined,
        input: inputText.slice(0, 20000),
        output: output.slice(0, 20000),
        metadata: {
          source,
          provider: (result && result.provider) || 'unknown',
          model,
          streamed: fnName === 'streamMessage',
          latencyMs: Date.now() - started,
          fellBack: !!(result && result.fallback),
          error: errMsg,
        },
      });
      t.generation({
        name: fnName,
        model,
        input: messages.map((m) => ({ role: m.role, content: asText(m.content).slice(0, 8000) })),
        output: output.slice(0, 20000),
        // Token counts are estimated (chars/4); exact billing lives in usage.js.
        usage: { input: Math.ceil(inputText.length / 4), output: Math.ceil(output.length / 4), unit: 'TOKENS' },
        metadata: { estimated: true, temperature: opts.temperature, maxTokens: opts.max_tokens },
        level: error ? 'ERROR' : 'DEFAULT',
        statusMessage: errMsg || undefined,
        startTime: new Date(started),
        endTime: new Date(),
      });
      // Fire-and-forget; swallow a rejected flush so it can't become an
      // unhandled rejection (it runs after this try/catch has returned).
      Promise.resolve(this.client.flushAsync()).catch(() => {});
    } catch {
      // observability must never break the model call
    }
  }

  async shutdown() {
    try {
      if (this.client) await this.client.shutdownAsync();
    } catch { /* noop */ }
  }
}

function createObservability(env = process.env) {
  return new LangfuseObservability(env);
}

module.exports = { LangfuseObservability, createObservability };
