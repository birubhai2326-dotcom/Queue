import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { today } from '../src/lib/util';

const DB = (env as any).DB as D1Database;
const PASSWORD = 'correct-horse-battery';
let ip = 0;

async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://test.local/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      // A fresh address per call keeps rate limits out of unrelated tests.
      'cf-connecting-ip': `10.0.${Math.floor(ip / 250)}.${ip++ % 250}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

interface Hospital {
  id: string; admin: string; doctor: string; doctorId: string; serviceId: string; roomId: string;
}

async function setupHospital(tag: string, superToken: string): Promise<Hospital> {
  const email = `admin-${tag}@example.com`;
  const reg = await api('POST', '/auth/hospitals/register', undefined, {
    hospitalName: `Hospital ${tag}`, address: 'Ward 1', phone: '9800000000', adminName: 'Admin', email, password: PASSWORD,
  });
  expect(reg.status).toBe(201);
  await api('PUT', `/platform/hospitals/${reg.body.id}/status`, superToken, { status: 'active' });
  const admin = (await api('POST', '/auth/staff/login', undefined, { email, password: PASSWORD })).body.token;
  const room = await api('POST', '/admin/rooms', admin, { name: 'Room 1' });
  const service = await api('POST', '/admin/services', admin, {
    name: 'General', tokenLimit: 30, homeBooking: true, qrEnabled: true,
  });
  const doctor = await api('POST', '/admin/doctors', admin, {
    name: `Doctor ${tag}`, email: `doc-${tag}@example.com`, password: PASSWORD, roomId: room.body.id, dailyCapacity: 30,
    serviceIds: [service.body.id],
    schedules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '00:00', end: '23:59' })),
  });
  expect([room.status, service.status, doctor.status]).toEqual([201, 201, 201]);
  const login = await api('POST', '/auth/staff/login', undefined, { email: `doc-${tag}@example.com`, password: PASSWORD });
  return { id: reg.body.id, admin, doctor: login.body.token, doctorId: doctor.body.id, serviceId: service.body.id, roomId: room.body.id };
}

async function registerPatient(tag: string) {
  const res = await api('POST', '/auth/patient/register', undefined, {
    name: `Patient ${tag}`, email: `p-${tag}@example.com`, password: PASSWORD,
  });
  expect(res.status).toBe(201);
  return res.body.token as string;
}

const booking = (h: Hospital, key: string = crypto.randomUUID()) => ({
  hospitalId: h.id, serviceId: h.serviceId, doctorId: h.doctorId, date: today('Asia/Kathmandu'),
  patient: { name: 'Sita', phone: '9811111111' }, idempotencyKey: key,
});

let superToken: string;
let A: Hospital;
let B: Hospital;

beforeAll(async () => {
  const boot = { token: 'test-only-bootstrap-token-0000', name: 'Root', email: 'root@example.com', password: PASSWORD };
  expect((await api('POST', '/auth/platform/bootstrap', undefined, boot)).status).toBe(201);
  expect((await api('POST', '/auth/platform/bootstrap', undefined, { ...boot, email: 'b@example.com' })).status).toBe(409);
  superToken = (await api('POST', '/auth/platform/login', undefined, { email: boot.email, password: PASSWORD })).body.token;
  A = await setupHospital('a', superToken);
  B = await setupHospital('b', superToken);
}, 120_000);

describe('authentication and roles', () => {
  it('rejects anonymous and malformed tokens', async () => {
    for (const path of ['/admin/dashboard', '/doctor/me', '/patient/tokens', '/platform/hospitals']) {
      expect((await api('GET', path)).status).toBe(401);
      expect((await api('GET', path, 'f'.repeat(64))).status).toBe(401);
    }
  });

  it('keeps every role inside its own routes', async () => {
    const patient = await registerPatient('roles');
    const matrix: [string, string][] = [
      [patient, '/admin/dashboard'], [patient, '/doctor/me'], [patient, '/platform/hospitals'],
      [A.doctor, '/admin/dashboard'], [A.doctor, '/admin/staff'], [A.doctor, '/platform/hospitals'],
      [A.admin, '/doctor/me'], [A.admin, '/platform/hospitals'], [A.admin, '/patient/tokens'],
    ];
    for (const [token, path] of matrix) expect((await api('GET', path, token)).status, path).toBe(403);
  });

  it('refuses platform login to non super admins', async () => {
    const res = await api('POST', '/auth/platform/login', undefined, { email: 'admin-a@example.com', password: PASSWORD });
    expect(res.status).toBe(403);
  });

  it('locks an account after five wrong passwords', async () => {
    await registerPatient('lock');
    const attempt = (password: string) => api('POST', '/auth/patient/login', undefined, { email: 'p-lock@example.com', password });
    for (let i = 0; i < 5; i++) expect((await attempt('wrong-password')).status).toBe(401);
    expect((await attempt(PASSWORD)).status).toBe(429);
  });

  it('logout and expiry end the session', async () => {
    const one = await registerPatient('logout');
    await api('POST', '/auth/logout', one);
    expect((await api('GET', '/patient/tokens', one)).status).toBe(401);
    const two = await registerPatient('expiry');
    await DB.prepare(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00Z' WHERE user_id = (SELECT id FROM users WHERE email = ?)`)
      .bind('p-expiry@example.com').run();
    expect((await api('GET', '/patient/tokens', two)).status).toBe(401);
  });

  it('suspension revokes staff access at once', async () => {
    const add = await api('POST', '/admin/staff', A.admin, { name: 'Second', email: 'second@example.com', password: PASSWORD });
    const second = (await api('POST', '/auth/staff/login', undefined, { email: 'second@example.com', password: PASSWORD })).body.token;
    expect((await api('GET', '/admin/dashboard', second)).status).toBe(200);
    await api('PUT', `/admin/staff/${add.body.id}/status`, A.admin, { status: 'suspended' });
    expect((await api('GET', '/admin/dashboard', second)).status).toBe(401);
  });
});

describe('tenant isolation', () => {
  it('lists only own resources', async () => {
    const doctors = (await api('GET', '/admin/doctors', A.admin)).body;
    expect(doctors.map((d: any) => d.id)).toEqual([A.doctorId]);
    expect((await api('GET', '/admin/rooms', B.admin)).body.map((r: any) => r.id)).toEqual([B.roomId]);
  });

  it('cannot read or change another hospital', async () => {
    const patient = await registerPatient('iso');
    const booked = await api('POST', '/patient/bookings', patient, booking(B));
    expect(booked.status).toBe(201);
    const queueId = booked.body.queue_id;
    const bPatient = (await api('GET', '/admin/patients', B.admin)).body[0].id;

    const room = { name: 'Taken over' };
    const attempts = [
      await api('PUT', `/admin/rooms/${B.roomId}`, A.admin, room),
      await api('GET', `/admin/patients/${bPatient}`, A.admin),
      await api('GET', `/admin/queues/${queueId}`, A.admin),
      await api('POST', `/admin/queues/${queueId}/pause`, A.admin),
      await api('POST', `/admin/tokens/${booked.body.id}/cancel`, A.admin),
      await api('GET', `/doctor/queues/${queueId}`, A.doctor),
      await api('POST', `/doctor/queues/${queueId}/next`, A.doctor),
      await api('POST', `/doctor/tokens/${booked.body.id}/skip`, A.doctor),
      await api('POST', '/admin/services', A.admin, {
        name: 'Cross', tokenLimit: 5, homeBooking: true, qrEnabled: false, doctorIds: [B.doctorId],
      }),
      await api('POST', '/admin/walk-ins', A.admin, {
        doctorId: A.doctorId, serviceId: A.serviceId, patientId: bPatient, idempotencyKey: 'cross-tenant-1',
      }),
    ];
    expect(attempts.map((a) => a.status)).toEqual(attempts.map(() => 404));
  });

  it('ignores a hospital id the caller does not belong to', async () => {
    const res = await api('POST', '/auth/staff/login', undefined, { email: 'admin-a@example.com', password: PASSWORD, hospitalId: B.id });
    expect(res.status).toBe(403);
  });

  it('refuses a booking that mixes hospitals', async () => {
    const patient = await registerPatient('mix');
    const res = await api('POST', '/patient/bookings', patient, { ...booking(A), doctorId: B.doctorId });
    expect(res.status).toBe(404);
  });

  it('keeps patients out of each other\'s tokens', async () => {
    const owner = await registerPatient('owner');
    const other = await registerPatient('other');
    const token = (await api('POST', '/patient/bookings', owner, booking(A))).body;
    expect((await api('GET', `/patient/tokens/${token.id}`, other)).status).toBe(404);
    expect((await api('POST', `/patient/tokens/${token.id}/cancel`, other)).status).toBe(404);
    expect((await api('GET', `/patient/tokens/${token.id}`, owner)).status).toBe(200);
  });
});

describe('queue engine', () => {
  let C: Hospital;
  beforeAll(async () => {
    C = await setupHospital('c', superToken);
  }, 60_000);

  it('gives simultaneous bookings distinct consecutive numbers', async () => {
    const patients = [];
    for (let i = 0; i < 12; i++) patients.push(await registerPatient(`race${i}`));
    const results = await Promise.all(patients.map((p) => api('POST', '/patient/bookings', p, booking(C))));
    expect(results.map((r) => r.status)).toEqual(patients.map(() => 201));
    expect(results.map((r) => r.body.number).sort((a, b) => a - b)).toEqual(patients.map((_, i) => i + 1));
  }, 120_000);

  it('returns the same token for a retried request and blocks a second one', async () => {
    const p = await registerPatient('retry');
    const request = booking(C);
    const [first, again] = await Promise.all([
      api('POST', '/patient/bookings', p, request),
      api('POST', '/patient/bookings', p, request),
    ]);
    expect(first.body.id).toBe(again.body.id);
    expect((await api('POST', '/patient/bookings', p, booking(C))).status).toBe(409);
  });

  it('stops at the doctor\'s daily capacity', async () => {
    await DB.prepare('UPDATE doctors SET daily_capacity = 13 WHERE id = ?').bind(C.doctorId).run();
    const p = await registerPatient('full');
    const res = await api('POST', '/patient/bookings', p, booking(C));
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('No tokens left');
    await DB.prepare('UPDATE doctors SET daily_capacity = 30 WHERE id = ?').bind(C.doctorId).run();
  });

  it('runs call, skip, recall, complete and emergency priority', async () => {
    const queueId = (await api('GET', '/doctor/queues', C.doctor)).body[0].id;
    expect((await api('POST', `/doctor/queues/${queueId}/next`, C.doctor)).status).toBe(409); // nobody has arrived
    const tokens = (await api('GET', `/doctor/queues/${queueId}`, C.doctor)).body;
    for (const t of tokens.slice(0, 3)) await api('POST', `/admin/tokens/${t.id}/arrive`, C.admin);
    await api('POST', `/doctor/tokens/${tokens[2].id}/emergency`, C.doctor);

    const first = await api('POST', `/doctor/queues/${queueId}/next`, C.doctor);
    expect(first.body.id).toBe(tokens[2].id);
    expect((await api('POST', `/doctor/queues/${queueId}/next`, C.doctor)).status).toBe(409); // one at a time
    expect((await api('POST', `/doctor/tokens/${first.body.id}/recall`, C.doctor)).body.status).toBe('called');
    expect((await api('POST', `/doctor/tokens/${first.body.id}/skip`, C.doctor)).body.status).toBe('skipped');

    const second = await api('POST', `/doctor/queues/${queueId}/next`, C.doctor);
    expect(second.body.number).toBe(1);
    expect((await api('POST', `/doctor/tokens/${second.body.id}/complete`, C.doctor)).body.status).toBe('completed');
    expect((await api('POST', `/doctor/tokens/${second.body.id}/complete`, C.doctor)).status).toBe(409);

    await api('POST', `/doctor/queues/${queueId}/pause`, C.doctor);
    expect((await api('POST', `/doctor/queues/${queueId}/next`, C.doctor)).status).toBe(409);
    await api('POST', `/doctor/queues/${queueId}/resume`, C.doctor);

    const events = await DB.prepare('SELECT DISTINCT type FROM queue_events WHERE queue_id = ?').bind(queueId).all();
    expect(events.results.map((e: any) => e.type)).toEqual(
      expect.arrayContaining(['issued', 'arrive', 'emergency', 'call', 'recall', 'skip', 'complete', 'paused', 'resumed']),
    );
  });

  it('issues walk-ins idempotently and shows them to the admin', async () => {
    const request = {
      doctorId: C.doctorId, serviceId: C.serviceId, patient: { name: 'Walk In', phone: '9822222222' }, idempotencyKey: 'walk-in-0001',
    };
    const one = await api('POST', '/admin/walk-ins', C.admin, request);
    const two = await api('POST', '/admin/walk-ins', C.admin, request);
    expect(one.status).toBe(201);
    expect(two.body.id).toBe(one.body.id);
    expect((await api('GET', '/admin/patients?q=Walk', C.admin)).body).toHaveLength(1);
    expect((await api('GET', '/admin/dashboard', C.admin)).body.queues[0].current_number).toBeNull();
    expect((await api('GET', '/admin/reports', C.admin)).body.byDoctor[0].completed).toBe(1);
  });
});
