// NDJSON streaming response for Next.js route handlers. `run(send)` emits
// events like { t:'token', v } / { t:'trail', v } / { t:'sources', v }.
export function ndjsonStream(run) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => { try { controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n')); } catch {} };
      try { await run(send); }
      catch (e) { send({ t: 'error', v: String((e && e.message) || e).slice(0, 300) }); }
      finally { try { controller.close(); } catch {} }
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
