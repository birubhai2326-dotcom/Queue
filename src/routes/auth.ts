import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { audit, checkPassword, createSession, hashPassword, rateLimit, requireRole, revokeSessions } from '../lib/auth';
import { body, HttpError, isUniqueViolation, now, uuid, zEmail, zId, zPassword, zText, zPhone } from '../lib/util';

export const auth = new Hono<AppEnv>();

const credentials = z.object({ email: zEmail, password: z.string().min(1).max(128) });
const BAD_LOGIN = 'Email or password is incorrect';

async function authenticate(env: AppEnv['Bindings'], email: string, password: string) {
  const user = await env.DB.prepare('SELECT id, name, password_hash, status, is_super_admin FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; name: string; password_hash: string; status: string; is_super_admin: number }>();
  const valid = await checkPassword(env, email, password, user?.password_hash ?? null);
  if (!user || !valid) {
    await audit(env, null, user?.id ?? null, 'login_failed');
    throw new HttpError(401, BAD_LOGIN);
  }
  if (user.status !== 'active') throw new HttpError(403, 'This account is suspended');
  return user;
}

auth.post('/patient/register', async (c) => {
  await rateLimit(c, 'register', 5);
  const input = await body(c, z.object({ name: zText(), email: zEmail, password: zPassword }));
  const id = uuid();
  const t = now();
  const hash = await hashPassword(c.env, input.email, input.password);
  try {
    await c.env.DB.prepare(
      'INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(id, input.email, input.name, hash, t, t)
      .run();
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, 'An account with this email already exists');
    throw error;
  }
  return c.json({ ...(await createSession(c.env, id, 'patient', null)), name: input.name }, 201);
});

auth.post('/patient/login', async (c) => {
  await rateLimit(c, 'login', 20);
  const input = await body(c, credentials);
  const user = await authenticate(c.env, input.email, input.password);
  return c.json({ ...(await createSession(c.env, user.id, 'patient', null)), name: user.name });
});

// Hospital admins and doctors. The hospital comes from the membership table;
// hospitalId in the request only selects between the caller's own memberships.
auth.post('/staff/login', async (c) => {
  await rateLimit(c, 'login', 20);
  const input = await body(c, credentials.extend({ hospitalId: zId.optional() }));
  const user = await authenticate(c.env, input.email, input.password);
  const { results } = await c.env.DB.prepare(
    `SELECT m.hospital_id, m.role, h.name AS hospital_name FROM hospital_members m JOIN hospitals h ON h.id = m.hospital_id
      WHERE m.user_id = ? AND m.status = 'active' AND h.status != 'suspended'`,
  )
    .bind(user.id)
    .all<{ hospital_id: string; role: 'hospital_admin' | 'doctor'; hospital_name: string }>();
  if (!results.length) throw new HttpError(403, 'This account has no hospital staff access');
  const chosen = input.hospitalId
    ? results.find((m) => m.hospital_id === input.hospitalId)
    : results.length === 1 ? results[0] : undefined;
  if (!chosen) {
    if (input.hospitalId) throw new HttpError(403, 'You do not have access to this');
    return c.json({ chooseHospital: results.map((m) => ({ id: m.hospital_id, name: m.hospital_name, role: m.role })) });
  }
  await audit(c.env, chosen.hospital_id, user.id, 'staff_login');
  return c.json({
    ...(await createSession(c.env, user.id, chosen.role, chosen.hospital_id)),
    name: user.name,
    hospitalName: chosen.hospital_name,
  });
});

auth.post('/platform/login', async (c) => {
  await rateLimit(c, 'login', 10);
  const input = await body(c, credentials);
  const user = await authenticate(c.env, input.email, input.password);
  if (!user.is_super_admin) throw new HttpError(403, 'You do not have access to this');
  await audit(c.env, null, user.id, 'platform_login');
  return c.json({ ...(await createSession(c.env, user.id, 'super_admin', null)), name: user.name });
});

// Creates the first platform administrator. Works once, and only when the
// BOOTSTRAP_TOKEN secret is set in Cloudflare.
auth.post('/platform/bootstrap', async (c) => {
  await rateLimit(c, 'bootstrap', 5);
  const input = await body(c, z.object({ token: z.string(), name: zText(), email: zEmail, password: zPassword }));
  const secret = c.env.BOOTSTRAP_TOKEN;
  if (!secret || secret.length < 24 || input.token !== secret) throw new HttpError(403, 'Setup is not available');
  const hash = await hashPassword(c.env, input.email, input.password);
  const id = uuid();
  const t = now();
  const result = await c.env.DB.prepare(
    `INSERT INTO users (id, email, name, password_hash, is_super_admin, created_at, updated_at)
     SELECT ?, ?, ?, ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_super_admin = 1)`,
  )
    .bind(id, input.email, input.name, hash, t, t)
    .run();
  if (!result.meta.changes) throw new HttpError(409, 'A platform administrator already exists');
  await audit(c.env, null, id, 'platform_bootstrap');
  return c.json({ ok: true }, 201);
});

// A new hospital stays pending (hidden from patients) until a super admin approves it.
auth.post('/hospitals/register', async (c) => {
  await rateLimit(c, 'hospital_register', 3, 3_600_000);
  const input = await body(
    c,
    z.object({
      hospitalName: zText(), address: zText(200), phone: zPhone,
      adminName: zText(), email: zEmail, password: zPassword,
    }),
  );
  const exists = await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(input.email).first();
  if (exists) throw new HttpError(409, 'An account with this email already exists. Use a different email');
  const hospitalId = uuid();
  const userId = uuid();
  const t = now();
  const slug = `${input.hospitalName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'hospital'}-${hospitalId.slice(0, 6)}`;
  const hash = await hashPassword(c.env, input.email, input.password);
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO hospitals (id, name, slug, address, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(hospitalId, input.hospitalName, slug, input.address, input.phone, t, t),
    c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(userId, input.email, input.adminName, hash, t, t),
    c.env.DB.prepare(
      `INSERT INTO hospital_members (id, hospital_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 'hospital_admin', ?, ?)`,
    ).bind(uuid(), hospitalId, userId, t, t),
  ]);
  await audit(c.env, hospitalId, userId, 'hospital_registered', hospitalId);
  return c.json({ id: hospitalId, status: 'pending' }, 201);
});

const anyRole = requireRole('super_admin', 'hospital_admin', 'doctor', 'patient');

auth.post('/logout', anyRole, async (c) => {
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?')
    .bind(now(), c.get('session').tokenHash)
    .run();
  return c.json({ ok: true });
});

auth.post('/password', anyRole, async (c) => {
  await rateLimit(c, 'password', 5);
  const input = await body(c, z.object({ current: z.string().max(128), next: zPassword }));
  const { userId } = c.get('session');
  const user = (await c.env.DB.prepare('SELECT email, password_hash FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string; password_hash: string }>())!;
  if (!(await checkPassword(c.env, user.email, input.current, user.password_hash))) {
    throw new HttpError(403, 'Current password is incorrect');
  }
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(await hashPassword(c.env, user.email, input.next), now(), userId)
    .run();
  await revokeSessions(c.env, userId);
  await audit(c.env, c.get('session').hospitalId, userId, 'password_changed');
  return c.json({ ok: true });
});
