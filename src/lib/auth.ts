import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv, Env, Role } from '../env';
import { HttpError, now, uuid } from './util';

const SESSION_HOURS: Record<Role, number> = { super_admin: 4, hospital_admin: 12, doctor: 12, patient: 24 * 14 };

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const authObject = (env: Env, key: string) => env.AUTH.get(env.AUTH.idFromName(key));

export const hashPassword = (env: Env, email: string, password: string) =>
  authObject(env, `login:${email}`).hash(password);

export async function checkPassword(env: Env, email: string, password: string, stored: string | null) {
  const result = await authObject(env, `login:${email}`).verify(password, stored);
  if (result === 'locked') throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes');
  return result === 'ok';
}

export async function rateLimit(c: Context<AppEnv>, name: string, limit: number, windowMs = 60_000) {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  if (!(await authObject(c.env, `rate:${name}:${ip}`).allow(limit, windowMs))) {
    throw new HttpError(429, 'Too many requests. Wait a moment and try again');
  }
}

export async function createSession(env: Env, userId: string, role: Role, hospitalId: string | null) {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const expiresAt = new Date(Date.now() + SESSION_HOURS[role] * 3_600_000).toISOString();
  await env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, role, hospital_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(await sha256(token), userId, role, hospitalId, now(), expiresAt)
    .run();
  return { token, expiresAt, role };
}

export const revokeSessions = (env: Env, userId: string, hospitalId?: string) =>
  env.DB.prepare(
    `UPDATE sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL AND (?3 IS NULL OR hospital_id = ?3)`,
  )
    .bind(now(), userId, hospitalId ?? null)
    .run();

/**
 * Authenticates the bearer token and requires one of `roles`. Account,
 * membership and hospital status are re-read on every request, so suspension
 * takes effect immediately.
 */
export const requireRole = (...roles: Role[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const token = c.req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!token) throw new HttpError(401, 'Sign in to continue');
    const tokenHash = await sha256(token);
    const row = await c.env.DB.prepare(
      `SELECT s.user_id, s.role, s.hospital_id, u.is_super_admin, m.role AS member_role, m.status AS member_status,
              h.status AS hospital_status
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN hospital_members m ON m.user_id = s.user_id AND m.hospital_id = s.hospital_id
         LEFT JOIN hospitals h ON h.id = s.hospital_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'`,
    )
      .bind(tokenHash, now())
      .first<{
        user_id: string; role: Role; hospital_id: string | null; is_super_admin: number;
        member_role: string | null; member_status: string | null; hospital_status: string | null;
      }>();
    if (!row) throw new HttpError(401, 'Your session has ended. Sign in again');

    if (!roles.includes(row.role)) throw new HttpError(403, 'You do not have access to this');
    if (row.role === 'super_admin' && !row.is_super_admin) throw new HttpError(403, 'You do not have access to this');
    if (row.role === 'hospital_admin' || row.role === 'doctor') {
      if (row.member_role !== row.role || row.member_status !== 'active') {
        throw new HttpError(403, 'Your access to this hospital has been removed');
      }
      if (row.hospital_status === 'suspended') throw new HttpError(403, 'This hospital is suspended');
    }

    c.set('session', { tokenHash, userId: row.user_id, role: row.role, hospitalId: row.hospital_id });
    await next();
  });

export const audit = (env: Env, hospitalId: string | null, actor: string | null, action: string, target?: string) =>
  env.DB.prepare(
    'INSERT INTO audit_logs (id, hospital_id, actor_user_id, action, target_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(uuid(), hospitalId, actor, action, target ?? null, now())
    .run();
