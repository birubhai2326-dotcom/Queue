import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { audit, rateLimit, requireRole } from '../lib/auth';
import { keyForToken, queueStub, unwrap } from '../lib/queue';
import { body, HttpError, now, today, uuid, zDate, zId, zPhone, zText } from '../lib/util';
import { activeHospital, doctorDates } from './public';

export const patient = new Hono<AppEnv>();
patient.use('*', requireRole('patient'));

export const patientDetails = z.object({
  name: zText(),
  phone: zPhone,
  dateOfBirth: zDate.nullish(),
  gender: z.enum(['female', 'male', 'other']).nullish(),
  address: z.string().trim().max(200).default(''),
});

const booking = z.object({
  hospitalId: zId,
  serviceId: zId,
  doctorId: zId,
  date: zDate,
  patient: patientDetails,
  joinCode: z.string().max(64).optional(),
  idempotencyKey: z.string().min(8).max(64),
});

/** The caller's token, found only through patient records linked to their account. */
async function ownToken(env: Env, userId: string, tokenId: string) {
  const row = await env.DB.prepare(
    `SELECT t.id, t.hospital_id, t.queue_id, t.number, t.status, t.priority, q.service_date AS date, q.status AS queue_status,
            h.name AS hospital_name, d.name AS doctor_name, s.name AS service_name, s.token_prefix, r.name AS room_name,
            p.name AS patient_name
       FROM queue_tokens t
       JOIN patients p ON p.id = t.patient_id AND p.user_id = ?
       JOIN queues q ON q.id = t.queue_id
       JOIN hospitals h ON h.id = t.hospital_id
       JOIN doctors d ON d.id = q.doctor_id
       JOIN services s ON s.id = q.service_id
       LEFT JOIN rooms r ON r.id = d.room_id
      WHERE t.id = ?`,
  )
    .bind(userId, tokenId)
    .first<{ id: string; hospital_id: string; queue_id: string; number: number; status: string; priority: number }>();
  if (!row) throw new HttpError(404, 'Token not found');
  return row;
}

patient.post('/bookings', async (c) => {
  await rateLimit(c, 'booking', 10);
  const input = await body(c, booking);
  const { userId } = c.get('session');
  const hospital = await activeHospital(c.env, input.hospitalId);

  const offer = await c.env.DB.prepare(
    `SELECT s.home_booking, s.qr_enabled, s.join_code FROM doctor_services ds
       JOIN services s ON s.id = ds.service_id AND s.active = 1
       JOIN doctors d ON d.id = ds.doctor_id AND d.active = 1
       JOIN hospital_members m ON m.id = d.member_id AND m.status = 'active'
      WHERE ds.hospital_id = ? AND ds.service_id = ? AND ds.doctor_id = ?`,
  )
    .bind(hospital.id, input.serviceId, input.doctorId)
    .first<{ home_booking: number; qr_enabled: number; join_code: string }>();
  if (!offer) throw new HttpError(404, 'This doctor does not offer that service');

  const viaQr = !!input.joinCode && !!offer.qr_enabled && input.joinCode === offer.join_code;
  if (input.joinCode && !viaQr) throw new HttpError(409, 'This QR code is no longer active');
  if (viaQr && input.date !== today(hospital.timezone)) throw new HttpError(409, 'QR booking is for today only');
  if (!viaQr && !offer.home_booking) throw new HttpError(409, 'Home booking is off for this service. Scan the QR code at the hospital');

  const dates = await doctorDates(c.env, hospital.id, input.doctorId, hospital.timezone);
  if (!dates.some((d) => d.date === input.date)) throw new HttpError(409, 'The doctor is not available on that date');

  // One patient record per account per hospital. Existing records are not
  // overwritten by booking; staff own corrections.
  const t = now();
  const p = input.patient;
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO patients (id, hospital_id, user_id, name, phone, date_of_birth, gender, address, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(uuid(), hospital.id, userId, p.name, p.phone, p.dateOfBirth ?? null, p.gender ?? null, p.address, t, t)
    .run();
  const record = (await c.env.DB.prepare('SELECT id FROM patients WHERE hospital_id = ? AND user_id = ?')
    .bind(hospital.id, userId)
    .first<{ id: string }>())!;

  const key = { hospitalId: hospital.id, doctorId: input.doctorId, serviceId: input.serviceId, date: input.date };
  const token = unwrap(
    await queueStub(c.env, key).issue(key, {
      patientId: record.id, source: viaQr ? 'qr' : 'web', idempotencyKey: input.idempotencyKey,
      emergency: false, actorUserId: userId,
    }),
  );
  await audit(c.env, hospital.id, userId, 'token_booked', token.id);
  return c.json(await ownToken(c.env, userId, token.id), 201);
});

patient.get('/tokens', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.number, t.status, q.service_date AS date, h.name AS hospital_name, d.name AS doctor_name,
            s.name AS service_name, s.token_prefix
       FROM queue_tokens t
       JOIN patients p ON p.id = t.patient_id AND p.user_id = ?
       JOIN queues q ON q.id = t.queue_id
       JOIN hospitals h ON h.id = t.hospital_id
       JOIN doctors d ON d.id = q.doctor_id
       JOIN services s ON s.id = q.service_id
      ORDER BY q.service_date DESC, t.created_at DESC LIMIT 100`,
  )
    .bind(c.get('session').userId)
    .all();
  return c.json(results);
});

// Live status: the caller's token plus counts. No other patient's data.
patient.get('/tokens/:id', async (c) => {
  const token = await ownToken(c.env, c.get('session').userId, c.req.param('id'));
  const line = await c.env.DB.prepare(
    `SELECT MAX(CASE WHEN status = 'called' THEN number END) AS current_number,
            COUNT(CASE WHEN status IN ('booked','waiting')
                        AND (priority > ?2 OR (priority = ?2 AND number < ?3)) THEN 1 END) AS ahead
       FROM queue_tokens WHERE queue_id = ?1`,
  )
    .bind(token.queue_id, token.priority, token.number)
    .first();
  return c.json({ ...token, ...line });
});

patient.post('/tokens/:id/cancel', async (c) => {
  const { userId } = c.get('session');
  const token = await ownToken(c.env, userId, c.req.param('id'));
  const key = await keyForToken(c.env, token.hospital_id, token.id);
  unwrap(await queueStub(c.env, key).act(key, token.id, 'cancel', userId));
  await audit(c.env, token.hospital_id, userId, 'token_cancelled', token.id);
  return c.json(await ownToken(c.env, userId, token.id));
});

patient.get('/profile', async (c) => {
  const row = await c.env.DB.prepare('SELECT name, email FROM users WHERE id = ?').bind(c.get('session').userId).first();
  return c.json(row);
});
