import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../env';
import { requireRole } from '../lib/auth';
import { hospitalTimezone, keyForQueue, keyForToken, listQueues, listTokens, queueStub, unwrap } from '../lib/queue';
import { HttpError, today, zDate } from '../lib/util';
import type { TokenAction } from '../do/queue';

type DoctorEnv = AppEnv & { Variables: { doctorId: string; hospitalId: string } };

// Doctors are scoped twice: to their hospital and to their own doctor record.
export const doctor = new Hono<DoctorEnv>();
doctor.use('*', requireRole('doctor'));
doctor.use(
  '*',
  createMiddleware<DoctorEnv>(async (c, next) => {
    const { userId, hospitalId } = c.get('session');
    const row = await c.env.DB.prepare(
      `SELECT d.id FROM doctors d JOIN hospital_members m ON m.id = d.member_id
        WHERE d.hospital_id = ? AND m.user_id = ? AND d.active = 1`,
    )
      .bind(hospitalId, userId)
      .first<{ id: string }>();
    if (!row) throw new HttpError(403, 'Your doctor profile is not active');
    c.set('doctorId', row.id);
    c.set('hospitalId', hospitalId!);
    await next();
  }),
);

doctor.get('/me', async (c) => {
  const hid = c.get('hospitalId');
  const id = c.get('doctorId');
  const profile = await c.env.DB.prepare(
    `SELECT d.name, d.department, d.daily_capacity, r.name AS room_name, h.name AS hospital_name
       FROM doctors d JOIN hospitals h ON h.id = d.hospital_id LEFT JOIN rooms r ON r.id = d.room_id
      WHERE d.hospital_id = ? AND d.id = ?`,
  )
    .bind(hid, id)
    .first();
  const services = await c.env.DB.prepare(
    `SELECT s.id, s.name FROM doctor_services ds JOIN services s ON s.id = ds.service_id
      WHERE ds.hospital_id = ? AND ds.doctor_id = ? ORDER BY s.name`,
  )
    .bind(hid, id)
    .all();
  const schedules = await c.env.DB.prepare(
    'SELECT weekday, start_time AS start, end_time AS end FROM doctor_schedules WHERE hospital_id = ? AND doctor_id = ? ORDER BY weekday, start_time',
  )
    .bind(hid, id)
    .all();
  return c.json({ ...profile, services: services.results, schedules: schedules.results });
});

doctor.get('/queues', async (c) => {
  const hid = c.get('hospitalId');
  const date = zDate.safeParse(c.req.query('date')).data ?? today(await hospitalTimezone(c.env, hid));
  return c.json(await listQueues(c.env, hid, date, c.get('doctorId')));
});

doctor.get('/queues/:id', async (c) => {
  await keyForQueue(c.env, c.get('hospitalId'), c.req.param('id'), c.get('doctorId'));
  return c.json(await listTokens(c.env, c.get('hospitalId'), c.req.param('id')));
});

doctor.post('/queues/:id/next', async (c) => {
  const key = await keyForQueue(c.env, c.get('hospitalId'), c.req.param('id'), c.get('doctorId'));
  return c.json(unwrap(await queueStub(c.env, key).next(key, c.get('session').userId)));
});

doctor.post('/queues/:id/:action{pause|resume}', async (c) => {
  const key = await keyForQueue(c.env, c.get('hospitalId'), c.req.param('id'), c.get('doctorId'));
  return c.json(unwrap(await queueStub(c.env, key).setPaused(key, c.req.param('action') === 'pause', c.get('session').userId)));
});

doctor.post('/tokens/:id/:action{arrive|call|recall|skip|complete|no_show|emergency}', async (c) => {
  const key = await keyForToken(c.env, c.get('hospitalId'), c.req.param('id'), c.get('doctorId'));
  const action = c.req.param('action') as TokenAction;
  return c.json(unwrap(await queueStub(c.env, key).act(key, c.req.param('id'), action, c.get('session').userId)));
});

/** Patients who hold or held a token with this doctor. */
doctor.get('/patients', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.name, p.gender, p.date_of_birth, COUNT(t.id) AS visits, MAX(q.service_date) AS last_date
       FROM queue_tokens t JOIN queues q ON q.id = t.queue_id JOIN patients p ON p.id = t.patient_id
      WHERE t.hospital_id = ? AND q.doctor_id = ? AND t.status != 'cancelled'
      GROUP BY p.id ORDER BY last_date DESC LIMIT 200`,
  )
    .bind(c.get('hospitalId'), c.get('doctorId'))
    .all();
  return c.json(results);
});

doctor.get('/history', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.number, t.status, q.service_date AS date, p.name AS patient_name, s.name AS service_name, s.token_prefix
       FROM queue_tokens t JOIN queues q ON q.id = t.queue_id JOIN patients p ON p.id = t.patient_id JOIN services s ON s.id = q.service_id
      WHERE t.hospital_id = ? AND q.doctor_id = ? AND t.status IN ('completed','skipped','no_show')
      ORDER BY q.service_date DESC, t.updated_at DESC LIMIT 200`,
  )
    .bind(c.get('hospitalId'), c.get('doctorId'))
    .all();
  return c.json(results);
});
