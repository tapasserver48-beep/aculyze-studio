import { findByEmail, verifyPassword, publicUser } from '../../../../lib/store';
import { signToken, sessionCookie } from '../../../../lib/auth';
import { rateLimit, clientIp, tooMany } from '../../../../lib/ratelimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const rl = rateLimit(`auth:${clientIp(req)}`, { limit: 10, windowMs: 60000 });
  if (!rl.ok) return tooMany(rl.retryAfter);
  const { email, password } = await req.json().catch(() => ({}));
  const user = findByEmail(email);
  if (!user || !verifyPassword(user, password)) {
    return Response.json({ error: 'Wrong email or password.', code: 'invalid' }, { status: 401 });
  }
  return new Response(JSON.stringify({ user: publicUser(user) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Set-Cookie': sessionCookie(signToken(user.id)) },
  });
}
