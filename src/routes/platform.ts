import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { audit, requireRole, revokeSessions } from '../lib/auth';
import { body, HttpError, now } from '../lib/util';

export const platform = new Hono<AppEnv>();
platform.use('*', requireRole('super_admin'));

platform.get('/hospitals', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, address, phone, status, created_at FROM hospitals ORDER BY created_at DESC',
  ).all();
  return c.json(results);
});

platform.put('/hospitals/:id/status', async (c) => {
  const { status } = await body(c, z.object({ status: z.enum(['active', 'suspended']) }));
  const id = c.req.param('id');
  const result = await c.env.DB.prepare('UPDATE hospitals SET status = ?, updated_at = ? WHERE id = ?').bind(status, now(), id).run();
  if (!result.meta.changes) throw new HttpError(404, 'Hospital not found');
  if (status === 'suspended') {
    await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE hospital_id = ? AND revoked_at IS NULL').bind(now(), id).run();
  }
  await audit(c.env, id, c.get('session').userId, `hospital_${status}`, id);
  return c.json({ ok: true });
});

platform.put('/users/status', async (c) => {
  const input = await body(c, z.object({ email: z.string().toLowerCase(), status: z.enum(['active', 'suspended']) }));
  const user = await c.env.DB.prepare('SELECT id, is_super_admin FROM users WHERE email = ?')
    .bind(input.email)
    .first<{ id: string; is_super_admin: number }>();
  if (!user) throw new HttpError(404, 'Account not found');
  if (user.is_super_admin) throw new HttpError(409, 'Platform administrators cannot be suspended here');
  await c.env.DB.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').bind(input.status, now(), user.id).run();
  if (input.status === 'suspended') await revokeSessions(c.env, user.id);
  await audit(c.env, null, c.get('session').userId, `user_${input.status}`, user.id);
  return c.json({ ok: true });
});
