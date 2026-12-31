import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { audit, hashPassword, requireRole, revokeSessions } from '../lib/auth';
import { hospitalTimezone, keyForQueue, keyForToken, listQueues, listTokens, queueStub, unwrap } from '../lib/queue';
import { addDays, body, HttpError, isUniqueViolation, now, today, uuid, zDate, zEmail, zId, zPassword, zPhone, zText, zTime } from '../lib/util';
import { patientDetails } from './patient';

// Every query below filters on session.hospitalId. It comes from the caller's
// membership, never from the URL or body.
export const admin = new Hono<AppEnv>();
admin.use('*', requireRole('hospital_admin'));

async function assertOwned(env: Env, table: 'rooms' | 'services' | 'doctors' | 'patients', hospitalId: string, ids: string[]) {
  for (const id of ids) {
    const found = await env.DB.prepare(`SELECT 1 FROM ${table} WHERE hospital_id = ? AND id = ?`).bind(hospitalId, id).first();
    if (!found) throw new HttpError(404, `${table.slice(0, -1)} not found`);
  }
}

async function unique<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, message);
    throw error;
  }
}

const all = async (statement: D1PreparedStatement) => (await statement.all()).results;

// ---- Dashboard and reports

admin.get('/dashboard', async (c) => {
  const hid = c.get('session').hospitalId!;
  const date = today(await hospitalTimezone(c.env, hid));
  const counts = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM doctors WHERE hospital_id = ?1 AND active = 1) AS doctors,
            (SELECT COUNT(*) FROM services WHERE hospital_id = ?1 AND active = 1) AS services,
            (SELECT COUNT(*) FROM rooms WHERE hospital_id = ?1 AND active = 1) AS rooms,
            (SELECT COUNT(*) FROM patients WHERE hospital_id = ?1) AS patients,
            (SELECT status FROM hospitals WHERE id = ?1) AS hospital_status`,
  )
    .bind(hid)
    .first();
  return c.json({ date, ...counts, queues: await listQueues(c.env, hid, date) });
});

admin.get('/reports', async (c) => {
  const hid = c.get('session').hospitalId!;
  const end = today(await hospitalTimezone(c.env, hid));
  const from = zDate.safeParse(c.req.query('from')).data ?? addDays(end, -29);
  const to = zDate.safeParse(c.req.query('to')).data ?? end;
  const byDoctor = await all(
    c.env.DB.prepare(
      `SELECT d.name AS doctor_name, COUNT(t.id) AS tokens,
              COUNT(CASE WHEN t.status = 'completed' THEN 1 END) AS completed,
              COUNT(CASE WHEN t.status = 'no_show' THEN 1 END) AS no_show,
              COUNT(CASE WHEN t.status = 'cancelled' THEN 1 END) AS cancelled,
              ROUND(AVG((julianday(t.called_at) - julianday(t.arrived_at)) * 1440)) AS avg_wait_minutes
         FROM queue_tokens t JOIN queues q ON q.id = t.queue_id JOIN doctors d ON d.id = q.doctor_id
        WHERE t.hospital_id = ? AND q.service_date BETWEEN ? AND ?
        GROUP BY d.id ORDER BY d.name`,
    ).bind(hid, from, to),
  );
  return c.json({ from, to, byDoctor });
});

admin.get('/activity', async (c) =>
  c.json(
    await all(
      c.env.DB.prepare(
        `SELECT a.action, a.created_at, u.name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
          WHERE a.hospital_id = ? ORDER BY a.created_at DESC LIMIT 100`,
      ).bind(c.get('session').hospitalId),
    ),
  ),
);

// ---- Hospital settings

admin.get('/hospital', async (c) =>
  c.json(
    await c.env.DB.prepare('SELECT id, name, address, phone, about, timezone, status FROM hospitals WHERE id = ?')
      .bind(c.get('session').hospitalId)
      .first(),
  ),
);

admin.put('/hospital', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(
    c,
    z.object({
      name: zText(), address: zText(200), phone: zPhone, about: z.string().trim().max(1000),
      timezone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz) || tz === 'Asia/Kathmandu', 'Unknown timezone'),
    }),
  );
  await c.env.DB.prepare('UPDATE hospitals SET name=?, address=?, phone=?, about=?, timezone=?, updated_at=? WHERE id=?')
    .bind(input.name, input.address, input.phone, input.about, input.timezone, now(), hospitalId)
    .run();
  await audit(c.env, hospitalId, userId, 'hospital_updated', hospitalId!);
  return c.json({ ok: true });
});

// ---- Rooms

const roomInput = z.object({
  name: zText(60), location: z.string().trim().max(120).default(''),
  available: z.boolean().default(true), active: z.boolean().default(true),
});

admin.get('/rooms', async (c) => {
  const hid = c.get('session').hospitalId!;
  const date = today(await hospitalTimezone(c.env, hid));
  return c.json(
    await all(
      c.env.DB.prepare(
        `SELECT r.id, r.name, r.location, r.available, r.active,
                (SELECT group_concat(name, ', ') FROM doctors d WHERE d.room_id = r.id) AS doctors,
                EXISTS (SELECT 1 FROM queue_tokens t JOIN queues q ON q.id = t.queue_id JOIN doctors d ON d.id = q.doctor_id
                         WHERE d.room_id = r.id AND q.service_date = ?2 AND t.status = 'called') AS occupied
           FROM rooms r WHERE r.hospital_id = ?1 ORDER BY r.name`,
      ).bind(hid, date),
    ),
  );
});

admin.post('/rooms', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(c, roomInput);
  const id = uuid();
  const t = now();
  await unique(
    c.env.DB.prepare('INSERT INTO rooms (id, hospital_id, name, location, available, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, hospitalId, input.name, input.location, +input.available, +input.active, t, t)
      .run(),
    'A room with this name already exists',
  );
  await audit(c.env, hospitalId, userId, 'room_created', id);
  return c.json({ id }, 201);
});

admin.put('/rooms/:id', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(c, roomInput);
  await assertOwned(c.env, 'rooms', hospitalId!, [c.req.param('id')]);
  await unique(
    c.env.DB.prepare('UPDATE rooms SET name=?, location=?, available=?, active=?, updated_at=? WHERE hospital_id=? AND id=?')
      .bind(input.name, input.location, +input.available, +input.active, now(), hospitalId, c.req.param('id'))
      .run(),
    'A room with this name already exists',
  );
  await audit(c.env, hospitalId, userId, 'room_updated', c.req.param('id'));
  return c.json({ ok: true });
});

// ---- Services

const serviceInput = z.object({
  name: zText(80), description: z.string().trim().max(500).default(''),
  tokenPrefix: z.string().trim().toUpperCase().regex(/^[A-Z]{1,3}$/, 'Use 1 to 3 letters').default('A'),
  tokenLimit: z.number().int().min(1).max(1000),
  homeBooking: z.boolean(), qrEnabled: z.boolean(), active: z.boolean().default(true),
  doctorIds: z.array(zId).max(100).default([]), roomIds: z.array(zId).max(100).default([]),
});

async function linkService(env: Env, hid: string, serviceId: string, doctorIds: string[], roomIds: string[]) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM doctor_services WHERE hospital_id = ? AND service_id = ?').bind(hid, serviceId),
    env.DB.prepare('DELETE FROM service_rooms WHERE hospital_id = ? AND service_id = ?').bind(hid, serviceId),
    ...[...new Set(doctorIds)].map((d) =>
      env.DB.prepare('INSERT INTO doctor_services (hospital_id, doctor_id, service_id) VALUES (?,?,?)').bind(hid, d, serviceId)),
    ...[...new Set(roomIds)].map((r) =>
      env.DB.prepare('INSERT INTO service_rooms (hospital_id, service_id, room_id) VALUES (?,?,?)').bind(hid, serviceId, r)),
  ]);
}

admin.get('/services', async (c) => {
  const hid = c.get('session').hospitalId!;
  const services = await all(
    c.env.DB.prepare(
      `SELECT id, name, description, token_prefix, token_limit, home_booking, qr_enabled, join_code, active
         FROM services WHERE hospital_id = ? ORDER BY name`,
    ).bind(hid),
  );
  const doctors = await all(c.env.DB.prepare('SELECT service_id, doctor_id FROM doctor_services WHERE hospital_id = ?').bind(hid));
  const rooms = await all(c.env.DB.prepare('SELECT service_id, room_id FROM service_rooms WHERE hospital_id = ?').bind(hid));
  const origin = new URL(c.req.url).origin;
  return c.json(
    services.map((s) => ({
      ...s,
      join_url: `${origin}/join/${s.join_code}`,
      doctor_ids: doctors.filter((d) => d.service_id === s.id).map((d) => d.doctor_id),
      room_ids: rooms.filter((r) => r.service_id === s.id).map((r) => r.room_id),
    })),
  );
});

admin.post('/services', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(c, serviceInput);
  await assertOwned(c.env, 'doctors', hospitalId!, input.doctorIds);
  await assertOwned(c.env, 'rooms', hospitalId!, input.roomIds);
  const id = uuid();
  const t = now();
  await unique(
    c.env.DB.prepare(
      `INSERT INTO services (id, hospital_id, name, description, token_prefix, token_limit, home_booking, qr_enabled, join_code, active, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
      .bind(id, hospitalId, input.name, input.description, input.tokenPrefix, input.tokenLimit, +input.homeBooking,
        +input.qrEnabled, uuid().replaceAll('-', ''), +input.active, t, t)
      .run(),
    'A service with this name already exists',
  );
  await linkService(c.env, hospitalId!, id, input.doctorIds, input.roomIds);
  await audit(c.env, hospitalId, userId, 'service_created', id);
  return c.json({ id }, 201);
});

admin.put('/services/:id', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const id = c.req.param('id');
  const input = await body(c, serviceInput);
  await assertOwned(c.env, 'services', hospitalId!, [id]);
  await assertOwned(c.env, 'doctors', hospitalId!, input.doctorIds);
  await assertOwned(c.env, 'rooms', hospitalId!, input.roomIds);
  await unique(
    c.env.DB.prepare(
      `UPDATE services SET name=?, description=?, token_prefix=?, token_limit=?, home_booking=?, qr_enabled=?, active=?, updated_at=?
        WHERE hospital_id=? AND id=?`,
    )
      .bind(input.name, input.description, input.tokenPrefix, input.tokenLimit, +input.homeBooking, +input.qrEnabled,
        +input.active, now(), hospitalId, id)
      .run(),
    'A service with this name already exists',
  );
  await linkService(c.env, hospitalId!, id, input.doctorIds, input.roomIds);
  await audit(c.env, hospitalId, userId, 'service_updated', id);
  return c.json({ ok: true });
});

// ---- Doctors

const doctorFields = z.object({
  name: zText(), department: z.string().trim().max(80).default(''),
  roomId: zId.nullish(), dailyCapacity: z.number().int().min(1).max(1000),
  serviceIds: z.array(zId).max(100).default([]),
  schedules: z
    .array(z.object({ weekday: z.number().int().min(0).max(6), start: zTime, end: zTime })
      .refine((s) => s.start < s.end, 'End time must be after start time'))
    .max(21).default([]),
  active: z.boolean().default(true),
});

async function saveDoctorLinks(env: Env, hid: string, doctorId: string, input: z.infer<typeof doctorFields>) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM doctor_services WHERE hospital_id = ? AND doctor_id = ?').bind(hid, doctorId),
    env.DB.prepare('DELETE FROM doctor_schedules WHERE hospital_id = ? AND doctor_id = ?').bind(hid, doctorId),
    ...[...new Set(input.serviceIds)].map((s) =>
      env.DB.prepare('INSERT INTO doctor_services (hospital_id, doctor_id, service_id) VALUES (?,?,?)').bind(hid, doctorId, s)),
    ...input.schedules.map((s) =>
      env.DB.prepare('INSERT INTO doctor_schedules (id, hospital_id, doctor_id, weekday, start_time, end_time) VALUES (?,?,?,?,?,?)')
        .bind(uuid(), hid, doctorId, s.weekday, s.start, s.end)),
  ]);
}

/** Adds a staff account to this hospital. Existing emails are refused, so one
 *  hospital can never take over or reset an account created elsewhere. */
async function createStaff(env: Env, hid: string, role: 'hospital_admin' | 'doctor', name: string, email: string, password: string) {
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  if (exists) throw new HttpError(409, 'An account with this email already exists. Use a different email');
  const userId = uuid();
  const memberId = uuid();
  const t = now();
  const hash = await hashPassword(env, email, password);
  await unique(
    env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .bind(userId, email, name, hash, t, t),
      env.DB.prepare('INSERT INTO hospital_members (id, hospital_id, user_id, role, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .bind(memberId, hid, userId, role, t, t),
    ]),
    'An account with this email already exists. Use a different email',
  );
  return { userId, memberId };
}

admin.get('/doctors', async (c) => {
  const hid = c.get('session').hospitalId!;
  const doctors = await all(
    c.env.DB.prepare(
      `SELECT d.id, d.name, d.department, d.room_id, r.name AS room_name, d.daily_capacity, d.active, u.email, m.id AS member_id
         FROM doctors d JOIN hospital_members m ON m.id = d.member_id JOIN users u ON u.id = m.user_id
         LEFT JOIN rooms r ON r.id = d.room_id WHERE d.hospital_id = ? ORDER BY d.name`,
    ).bind(hid),
  );
  const links = await all(c.env.DB.prepare('SELECT doctor_id, service_id FROM doctor_services WHERE hospital_id = ?').bind(hid));
  const schedules = await all(
    c.env.DB.prepare('SELECT doctor_id, weekday, start_time AS start, end_time AS end FROM doctor_schedules WHERE hospital_id = ? ORDER BY weekday, start_time').bind(hid),
  );
  return c.json(
    doctors.map((d) => ({
      ...d,
      service_ids: links.filter((l) => l.doctor_id === d.id).map((l) => l.service_id),
      schedules: schedules.filter((s) => s.doctor_id === d.id).map(({ weekday, start, end }) => ({ weekday, start, end })),
    })),
  );
});

admin.post('/doctors', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(c, doctorFields.extend({ email: zEmail, password: zPassword }));
  await assertOwned(c.env, 'services', hospitalId!, input.serviceIds);
  if (input.roomId) await assertOwned(c.env, 'rooms', hospitalId!, [input.roomId]);
  const { memberId } = await createStaff(c.env, hospitalId!, 'doctor', input.name, input.email, input.password);
  const id = uuid();
  const t = now();
  await c.env.DB.prepare(
    'INSERT INTO doctors (id, hospital_id, member_id, name, department, room_id, daily_capacity, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  )
    .bind(id, hospitalId, memberId, input.name, input.department, input.roomId ?? null, input.dailyCapacity, +input.active, t, t)
    .run();
  await saveDoctorLinks(c.env, hospitalId!, id, input);
  await audit(c.env, hospitalId, userId, 'doctor_created', id);
  return c.json({ id }, 201);
});

admin.put('/doctors/:id', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const id = c.req.param('id');
  const input = await body(c, doctorFields);
  await assertOwned(c.env, 'doctors', hospitalId!, [id]);
  await assertOwned(c.env, 'services', hospitalId!, input.serviceIds);
  if (input.roomId) await assertOwned(c.env, 'rooms', hospitalId!, [input.roomId]);
  await c.env.DB.prepare(
    'UPDATE doctors SET name=?, department=?, room_id=?, daily_capacity=?, active=?, updated_at=? WHERE hospital_id=? AND id=?',
  )
    .bind(input.name, input.department, input.roomId ?? null, input.dailyCapacity, +input.active, now(), hospitalId, id)
    .run();
  await saveDoctorLinks(c.env, hospitalId!, id, input);
  await audit(c.env, hospitalId, userId, 'doctor_updated', id);
  return c.json({ ok: true });
});

// ---- Staff accounts (admins and doctor credentials)

async function member(env: Env, hid: string, id: string) {
  const row = await env.DB.prepare(
    `SELECT m.id, m.user_id, u.email, (SELECT COUNT(*) FROM hospital_members o WHERE o.user_id = m.user_id) AS memberships
       FROM hospital_members m JOIN users u ON u.id = m.user_id WHERE m.hospital_id = ? AND m.id = ?`,
  )
    .bind(hid, id)
    .first<{ id: string; user_id: string; email: string; memberships: number }>();
  if (!row) throw new HttpError(404, 'Staff member not found');
  return row;
}

admin.get('/staff', async (c) =>
  c.json(
    await all(
      c.env.DB.prepare(
        `SELECT m.id, m.role, m.status, u.name, u.email FROM hospital_members m JOIN users u ON u.id = m.user_id
          WHERE m.hospital_id = ? ORDER BY m.role DESC, u.name`,
      ).bind(c.get('session').hospitalId),
    ),
  ),
);

admin.post('/staff', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const input = await body(c, z.object({ name: zText(), email: zEmail, password: zPassword }));
  const { memberId } = await createStaff(c.env, hospitalId!, 'hospital_admin', input.name, input.email, input.password);
  await audit(c.env, hospitalId, userId, 'admin_added', memberId);
  return c.json({ id: memberId }, 201);
});

admin.put('/staff/:id/status', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const { status } = await body(c, z.object({ status: z.enum(['active', 'suspended']) }));
  const target = await member(c.env, hospitalId!, c.req.param('id'));
  if (target.user_id === userId) throw new HttpError(409, 'You cannot change your own access');
  await c.env.DB.prepare('UPDATE hospital_members SET status = ?, updated_at = ? WHERE hospital_id = ? AND id = ?')
    .bind(status, now(), hospitalId, target.id)
    .run();
  if (status === 'suspended') await revokeSessions(c.env, target.user_id, hospitalId!);
  await audit(c.env, hospitalId, userId, `staff_${status}`, target.id);
  return c.json({ ok: true });
});

admin.put('/staff/:id/password', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const { password } = await body(c, z.object({ password: zPassword }));
  const target = await member(c.env, hospitalId!, c.req.param('id'));
  if (target.memberships > 1) throw new HttpError(409, 'This account belongs to more than one hospital and must change its own password');
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(await hashPassword(c.env, target.email, password), now(), target.user_id)
    .run();
  await revokeSessions(c.env, target.user_id);
  await audit(c.env, hospitalId, userId, 'staff_password_reset', target.id);
  return c.json({ ok: true });
});

// ---- Patients

admin.get('/patients', async (c) => {
  const q = `%${(c.req.query('q') ?? '').slice(0, 60).replace(/[%_\\]/g, '\\$&')}%`;
  return c.json(
    await all(
      c.env.DB.prepare(
        `SELECT id, name, phone, date_of_birth, gender FROM patients
          WHERE hospital_id = ?1 AND (name LIKE ?2 ESCAPE '\\' OR phone LIKE ?2 ESCAPE '\\') ORDER BY name LIMIT 100`,
      ).bind(c.get('session').hospitalId, q),
    ),
  );
});

admin.get('/patients/:id', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const record = await c.env.DB.prepare(
    'SELECT id, name, phone, date_of_birth, gender, address FROM patients WHERE hospital_id = ? AND id = ?',
  )
    .bind(hospitalId, c.req.param('id'))
    .first();
  if (!record) throw new HttpError(404, 'patient not found');
  const history = await all(
    c.env.DB.prepare(
      `SELECT t.number, t.status, q.service_date AS date, d.name AS doctor_name, s.name AS service_name
         FROM queue_tokens t JOIN queues q ON q.id = t.queue_id JOIN doctors d ON d.id = q.doctor_id JOIN services s ON s.id = q.service_id
        WHERE t.hospital_id = ? AND t.patient_id = ? ORDER BY q.service_date DESC LIMIT 100`,
    ).bind(hospitalId, c.req.param('id')),
  );
  await audit(c.env, hospitalId, userId, 'patient_viewed', c.req.param('id'));
  return c.json({ ...record, history });
});

admin.put('/patients/:id', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const p = await body(c, patientDetails);
  await assertOwned(c.env, 'patients', hospitalId!, [c.req.param('id')]);
  await c.env.DB.prepare(
    'UPDATE patients SET name=?, phone=?, date_of_birth=?, gender=?, address=?, updated_at=? WHERE hospital_id=? AND id=?',
  )
    .bind(p.name, p.phone, p.dateOfBirth ?? null, p.gender ?? null, p.address, now(), hospitalId, c.req.param('id'))
    .run();
  await audit(c.env, hospitalId, userId, 'patient_updated', c.req.param('id'));
  return c.json({ ok: true });
});

// Registers a walk-in (or picks an existing patient) and issues today's token.
admin.post('/walk-ins', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const hid = hospitalId!;
  const input = await body(
    c,
    z.object({
      doctorId: zId, serviceId: zId, patientId: zId.optional(), patient: patientDetails.optional(),
      emergency: z.boolean().default(false), idempotencyKey: z.string().min(8).max(64),
    }).refine((v) => !!v.patientId !== !!v.patient, 'Send patientId or patient details'),
  );
  const offer = await c.env.DB.prepare(
    `SELECT 1 FROM doctor_services ds JOIN doctors d ON d.id = ds.doctor_id AND d.active = 1
       JOIN services s ON s.id = ds.service_id AND s.active = 1
      WHERE ds.hospital_id = ? AND ds.doctor_id = ? AND ds.service_id = ?`,
  )
    .bind(hid, input.doctorId, input.serviceId)
    .first();
  if (!offer) throw new HttpError(404, 'This doctor does not offer that service');

  // A retried request must not create a second patient record.
  const patientId = input.patientId ?? (await derivedId(`${hid}:${input.idempotencyKey}`));
  if (input.patientId) {
    await assertOwned(c.env, 'patients', hid, [input.patientId]);
  } else {
    const p = input.patient!;
    const t = now();
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO patients (id, hospital_id, name, phone, date_of_birth, gender, address, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    )
      .bind(patientId, hid, p.name, p.phone, p.dateOfBirth ?? null, p.gender ?? null, p.address, t, t)
      .run();
  }
  const key = { hospitalId: hid, doctorId: input.doctorId, serviceId: input.serviceId, date: today(await hospitalTimezone(c.env, hid)) };
  const token = unwrap(
    await queueStub(c.env, key).issue(key, {
      patientId, source: 'walk_in', idempotencyKey: input.idempotencyKey, emergency: input.emergency, actorUserId: userId,
    }),
  );
  await audit(c.env, hid, userId, 'walk_in_registered', token.id);
  return c.json(token, 201);
});

async function derivedId(seed: string) {
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)))]
    .map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ---- Queue monitoring and front-desk actions

admin.get('/queues', async (c) => {
  const hid = c.get('session').hospitalId!;
  const date = zDate.safeParse(c.req.query('date')).data ?? today(await hospitalTimezone(c.env, hid));
  return c.json(await listQueues(c.env, hid, date));
});

admin.get('/queues/:id', async (c) => {
  const hid = c.get('session').hospitalId!;
  await keyForQueue(c.env, hid, c.req.param('id'));
  return c.json(await listTokens(c.env, hid, c.req.param('id')));
});

admin.post('/queues/:id/:action{pause|resume}', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const key = await keyForQueue(c.env, hospitalId!, c.req.param('id'));
  const paused = c.req.param('action') === 'pause';
  const result = unwrap(await queueStub(c.env, key).setPaused(key, paused, userId));
  await audit(c.env, hospitalId, userId, paused ? 'queue_paused' : 'queue_resumed', c.req.param('id'));
  return c.json(result);
});

admin.post('/tokens/:id/:action{arrive|no_show|cancel|emergency}', async (c) => {
  const { hospitalId, userId } = c.get('session');
  const action = c.req.param('action') as 'arrive' | 'no_show' | 'cancel' | 'emergency';
  const key = await keyForToken(c.env, hospitalId!, c.req.param('id'));
  const token = unwrap(await queueStub(c.env, key).act(key, c.req.param('id'), action, userId));
  await audit(c.env, hospitalId, userId, `token_${action}`, token.id);
  return c.json(token);
});
