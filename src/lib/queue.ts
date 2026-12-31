import type { QueueKey, QueueResult } from '../do/queue';
import type { Env } from '../env';
import { HttpError } from './util';

export const queueStub = (env: Env, k: QueueKey) =>
  env.QUEUE.get(env.QUEUE.idFromName(`${k.hospitalId}:${k.doctorId}:${k.serviceId}:${k.date}`));

export function unwrap<T>(result: QueueResult<T>): T {
  if (!result.ok) throw new HttpError(result.status, result.error);
  return result.value;
}

/** Finds a queue or token's key, scoped to one hospital (and optionally one doctor). */
export async function keyForToken(env: Env, hospitalId: string, tokenId: string, doctorId?: string): Promise<QueueKey> {
  const row = await env.DB.prepare(
    `SELECT q.doctor_id, q.service_id, q.service_date FROM queue_tokens t JOIN queues q ON q.id = t.queue_id
      WHERE t.id = ?1 AND t.hospital_id = ?2 AND (?3 IS NULL OR q.doctor_id = ?3)`,
  )
    .bind(tokenId, hospitalId, doctorId ?? null)
    .first<{ doctor_id: string; service_id: string; service_date: string }>();
  if (!row) throw new HttpError(404, 'Token not found');
  return { hospitalId, doctorId: row.doctor_id, serviceId: row.service_id, date: row.service_date };
}

export async function keyForQueue(env: Env, hospitalId: string, queueId: string, doctorId?: string): Promise<QueueKey> {
  const row = await env.DB.prepare(
    `SELECT doctor_id, service_id, service_date FROM queues
      WHERE id = ?1 AND hospital_id = ?2 AND (?3 IS NULL OR doctor_id = ?3)`,
  )
    .bind(queueId, hospitalId, doctorId ?? null)
    .first<{ doctor_id: string; service_id: string; service_date: string }>();
  if (!row) throw new HttpError(404, 'Queue not found');
  return { hospitalId, doctorId: row.doctor_id, serviceId: row.service_id, date: row.service_date };
}

export async function listQueues(env: Env, hospitalId: string, date: string, doctorId?: string) {
  const { results } = await env.DB.prepare(
    `SELECT q.id, q.status, q.service_date, q.doctor_id, q.service_id, d.name AS doctor_name, s.name AS service_name,
            s.token_prefix, r.name AS room_name,
            COUNT(CASE WHEN t.status = 'waiting' THEN 1 END) AS waiting,
            COUNT(CASE WHEN t.status = 'booked' THEN 1 END) AS booked,
            COUNT(CASE WHEN t.status = 'completed' THEN 1 END) AS completed,
            MAX(CASE WHEN t.status = 'called' THEN t.number END) AS current_number
       FROM queues q
       JOIN doctors d ON d.id = q.doctor_id
       JOIN services s ON s.id = q.service_id
       LEFT JOIN rooms r ON r.id = d.room_id
       LEFT JOIN queue_tokens t ON t.queue_id = q.id
      WHERE q.hospital_id = ?1 AND q.service_date = ?2 AND (?3 IS NULL OR q.doctor_id = ?3)
      GROUP BY q.id ORDER BY d.name, s.name`,
  )
    .bind(hospitalId, date, doctorId ?? null)
    .all();
  return results;
}

export async function listTokens(env: Env, hospitalId: string, queueId: string) {
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.number, t.status, t.priority, t.source, t.arrived_at, t.called_at, t.completed_at,
            p.id AS patient_id, p.name AS patient_name, p.gender, p.date_of_birth
       FROM queue_tokens t JOIN patients p ON p.id = t.patient_id
      WHERE t.hospital_id = ? AND t.queue_id = ? ORDER BY t.priority DESC, t.number`,
  )
    .bind(hospitalId, queueId)
    .all();
  return results;
}

export async function hospitalTimezone(env: Env, hospitalId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT timezone FROM hospitals WHERE id = ?').bind(hospitalId).first<{ timezone: string }>();
  if (!row) throw new HttpError(404, 'Hospital not found');
  return row.timezone;
}
