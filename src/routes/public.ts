import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import { addDays, HttpError, today, weekday } from '../lib/util';

/** Unauthenticated catalogue. Only active hospitals and non-personal fields. */
export const publicApi = new Hono<AppEnv>();

export async function activeHospital(env: Env, id: string) {
  const row = await env.DB.prepare(
    `SELECT id, name, address, phone, about, timezone FROM hospitals WHERE id = ? AND status = 'active'`,
  )
    .bind(id)
    .first<{ id: string; name: string; address: string; phone: string; about: string; timezone: string }>();
  if (!row) throw new HttpError(404, 'Hospital not found');
  return row;
}

/** Bookable dates for a doctor in the next 30 days, from the weekly schedule. */
export async function doctorDates(env: Env, hospitalId: string, doctorId: string, timeZone: string) {
  const { results } = await env.DB.prepare(
    'SELECT weekday, start_time, end_time FROM doctor_schedules WHERE hospital_id = ? AND doctor_id = ? ORDER BY start_time',
  )
    .bind(hospitalId, doctorId)
    .all<{ weekday: number; start_time: string; end_time: string }>();
  const start = today(timeZone);
  return Array.from({ length: 30 }, (_, i) => addDays(start, i)).flatMap((date) => {
    const slots = results.filter((s) => s.weekday === weekday(date));
    return slots.length ? [{ date, hours: slots.map((s) => `${s.start_time}–${s.end_time}`).join(', ') }] : [];
  });
}

publicApi.get('/hospitals', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, address FROM hospitals WHERE status = 'active' ORDER BY name LIMIT 200`,
  ).all();
  return c.json(results);
});

publicApi.get('/hospitals/:id', async (c) => {
  const hospital = await activeHospital(c.env, c.req.param('id'));
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, description, home_booking FROM services WHERE hospital_id = ? AND active = 1 ORDER BY name`,
  )
    .bind(hospital.id)
    .all();
  return c.json({ ...hospital, services: results });
});

publicApi.get('/hospitals/:id/services/:serviceId/doctors', async (c) => {
  const hospital = await activeHospital(c.env, c.req.param('id'));
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.name, d.department FROM doctor_services ds
       JOIN doctors d ON d.id = ds.doctor_id AND d.active = 1
       JOIN services s ON s.id = ds.service_id AND s.active = 1
       JOIN hospital_members m ON m.id = d.member_id AND m.status = 'active'
      WHERE ds.hospital_id = ? AND ds.service_id = ? ORDER BY d.name`,
  )
    .bind(hospital.id, c.req.param('serviceId'))
    .all();
  return c.json(results);
});

publicApi.get('/hospitals/:id/doctors/:doctorId/dates', async (c) => {
  const hospital = await activeHospital(c.env, c.req.param('id'));
  return c.json(await doctorDates(c.env, hospital.id, c.req.param('doctorId'), hospital.timezone));
});

publicApi.get('/join/:code', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT s.id AS service_id, s.name AS service_name, h.id AS hospital_id, h.name AS hospital_name, h.timezone
       FROM services s JOIN hospitals h ON h.id = s.hospital_id
      WHERE s.join_code = ? AND s.qr_enabled = 1 AND s.active = 1 AND h.status = 'active'`,
  )
    .bind(c.req.param('code'))
    .first<{ service_id: string; service_name: string; hospital_id: string; hospital_name: string; timezone: string }>();
  if (!row) throw new HttpError(404, 'This QR code is no longer active');
  return c.json({ ...row, date: today(row.timezone) });
});
