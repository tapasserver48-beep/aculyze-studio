import { createUser, publicUser } from '../../../../lib/store';
import { signToken, sessionCookie } from '../../../../lib/auth';
import { rateLimit, clientIp, tooMany } from '../../../../lib/ratelimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const rl = rateLimit(`auth:${clientIp(req)}`, { limit: 8, windowMs: 60000 });
  if (!rl.ok) return tooMany(rl.retryAfter);
  const { name, email, password } = await req.json().catch(() => ({}));
  try {
    const u = createUser({ name, email, password });
    return new Response(JSON.stringify({ user: publicUser(u) }), {
      status: 201,
      headers: { 'Content-Type': 'application/json', 'Set-Cookie': sessionCookie(signToken(u.id)) },
    });
  } catch (e) {
    return Response.json({ error: e.message || 'Could not create the account.', code: e.code || 'error' }, { status: 400 });
  }
}
