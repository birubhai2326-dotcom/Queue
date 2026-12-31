import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { isUniqueViolation, now, uuid } from '../lib/util';

// One QueueDO per hospital + doctor + service + date. It is the only writer of
// that queue's tokens. A promise-chain lock serializes operations, because
// Durable Object input gates do not cover awaits on D1. D1 is the durable
// record, so an evicted or restarted object rebuilds everything from it.

export interface QueueKey {
  hospitalId: string;
  doctorId: string;
  serviceId: string;
  date: string;
}

export type TokenAction = 'arrive' | 'call' | 'skip' | 'complete' | 'no_show' | 'cancel' | 'emergency' | 'recall';

export type QueueResult<T = TokenRow> = { ok: true; value: T } | { ok: false; status: 404 | 409; error: string };

export interface TokenRow {
  id: string;
  queue_id: string;
  patient_id: string;
  number: number;
  status: string;
  priority: number;
  source: string;
}

export interface IssueInput {
  patientId: string;
  source: 'web' | 'qr' | 'walk_in';
  idempotencyKey: string;
  emergency: boolean;
  actorUserId: string;
}

/** Allowed source states per action. `to` is the resulting state. */
const TRANSITIONS: Record<TokenAction, { from: string[]; to?: string }> = {
  arrive: { from: ['booked', 'skipped'], to: 'waiting' },
  call: { from: ['waiting', 'skipped'], to: 'called' },
  recall: { from: ['called', 'skipped'], to: 'called' },
  skip: { from: ['called'], to: 'skipped' },
  complete: { from: ['called'], to: 'completed' },
  no_show: { from: ['booked', 'called', 'skipped'], to: 'no_show' },
  cancel: { from: ['booked', 'waiting', 'skipped'], to: 'cancelled' },
  emergency: { from: ['booked', 'waiting', 'skipped'] },
};

const fail = (status: 404 | 409, error: string) => ({ ok: false as const, status, error });
const ok = <T>(value: T) => ({ ok: true as const, value });

export class QueueDO extends DurableObject<Env> {
  private tail: Promise<unknown> = Promise.resolve();

  private locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async queueRow(key: QueueKey): Promise<{ id: string; status: string }> {
    const db = this.env.DB;
    const t = now();
    await db
      .prepare(
        `INSERT OR IGNORE INTO queues (id, hospital_id, doctor_id, service_id, service_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(uuid(), key.hospitalId, key.doctorId, key.serviceId, key.date, t, t)
      .run();
    return (await db
      .prepare('SELECT id, status FROM queues WHERE hospital_id = ? AND doctor_id = ? AND service_id = ? AND service_date = ?')
      .bind(key.hospitalId, key.doctorId, key.serviceId, key.date)
      .first<{ id: string; status: string }>())!;
  }

  private event(key: QueueKey, queueId: string, tokenId: string | null, actor: string, type: string) {
    return this.env.DB.prepare(
      'INSERT INTO queue_events (id, hospital_id, queue_id, token_id, actor_user_id, type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(uuid(), key.hospitalId, queueId, tokenId, actor, type, now());
  }

  private token(queueId: string, id: string) {
    return this.env.DB.prepare('SELECT * FROM queue_tokens WHERE queue_id = ? AND id = ?')
      .bind(queueId, id)
      .first<TokenRow>();
  }

  issue(key: QueueKey, input: IssueInput): Promise<QueueResult> {
    return this.locked(async () => {
      const db = this.env.DB;
      const queue = await this.queueRow(key);
      const byKey = () =>
        db
          .prepare('SELECT * FROM queue_tokens WHERE queue_id = ? AND idempotency_key = ?')
          .bind(queue.id, input.idempotencyKey)
          .first<TokenRow>();

      const repeat = await byKey();
      if (repeat) {
        return repeat.patient_id === input.patientId ? ok(repeat) : fail(409, 'This request key was already used');
      }
      if (queue.status === 'paused' && input.source !== 'walk_in') return fail(409, 'This queue is paused');

      const id = uuid();
      const t = now();
      const status = input.source === 'walk_in' ? 'waiting' : 'booked';
      // Limits are checked inside the INSERT, so they stay correct even when the
      // same doctor's other service queues are booking at the same moment.
      const insert = db
        .prepare(
          `INSERT INTO queue_tokens (id, hospital_id, queue_id, patient_id, number, status, priority, source,
                                     idempotency_key, arrived_at, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, (SELECT COALESCE(MAX(number), 0) + 1 FROM queue_tokens WHERE queue_id = ?3),
                  ?5, ?6, ?7, ?8, ?9, ?10, ?10
            WHERE (SELECT COUNT(*) FROM queue_tokens WHERE queue_id = ?3 AND status != 'cancelled')
                    < (SELECT token_limit FROM services WHERE hospital_id = ?2 AND id = ?11)
              AND (SELECT COUNT(*) FROM queue_tokens t JOIN queues q ON q.id = t.queue_id
                    WHERE q.hospital_id = ?2 AND q.doctor_id = ?12 AND q.service_date = ?13 AND t.status != 'cancelled')
                    < (SELECT daily_capacity FROM doctors WHERE hospital_id = ?2 AND id = ?12)`,
        )
        .bind(
          id, key.hospitalId, queue.id, input.patientId, status, input.emergency ? 1 : 0, input.source,
          input.idempotencyKey, status === 'waiting' ? t : null, t, key.serviceId, key.doctorId, key.date,
        );
      try {
        const result = await insert.run();
        if (!result.meta.changes) return fail(409, 'No tokens left for this date');
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return fail(409, 'This patient already has a token in this queue');
      }
      await this.event(key, queue.id, id, input.actorUserId, 'issued').run();
      return ok((await this.token(queue.id, id))!);
    });
  }

  act(key: QueueKey, tokenId: string, action: TokenAction, actor: string): Promise<QueueResult> {
    return this.locked(async () => {
      const queue = await this.queueRow(key);
      return this.apply(key, queue.id, tokenId, action, actor);
    });
  }

  private async apply(key: QueueKey, queueId: string, tokenId: string, action: TokenAction, actor: string): Promise<QueueResult> {
    const db = this.env.DB;
    const token = await this.token(queueId, tokenId);
    if (!token) return fail(404, 'Token not found in this queue');
    const rule = TRANSITIONS[action];
    if (!rule.from.includes(token.status)) return fail(409, `Cannot ${action.replace('_', ' ')} a ${token.status} token`);

    const t = now();
    const to = rule.to ?? token.status;
    // A doctor serves one patient at a time, across every service queue.
    const oneAtATime =
      to === 'called'
        ? `AND NOT EXISTS (SELECT 1 FROM queue_tokens o JOIN queues q ON q.id = o.queue_id
             WHERE q.hospital_id = ?7 AND q.doctor_id = ?8 AND q.service_date = ?9 AND o.status = 'called' AND o.id != ?1)`
        : `AND ?7 IS NOT NULL AND ?8 IS NOT NULL AND ?9 IS NOT NULL`;
    const result = await db
      .prepare(
        `UPDATE queue_tokens SET status = ?2, priority = ?3, updated_at = ?4,
            arrived_at = CASE WHEN ?5 = 'arrive' THEN ?4 ELSE arrived_at END,
            called_at = CASE WHEN ?2 = 'called' THEN ?4 ELSE called_at END,
            completed_at = CASE WHEN ?2 = 'completed' THEN ?4 ELSE completed_at END
          WHERE id = ?1 AND status = ?6 ${oneAtATime}`,
      )
      .bind(tokenId, to, action === 'emergency' ? 1 : token.priority, t, action, token.status,
        key.hospitalId, key.doctorId, key.date)
      .run();
    if (!result.meta.changes) return fail(409, 'Complete or skip the current patient first');

    const statements = [this.event(key, queueId, tokenId, actor, action)];
    if (to === 'called') {
      statements.push(
        db
          .prepare(
            `INSERT INTO notifications (id, hospital_id, user_id, token_id, message, created_at)
             SELECT ?, p.hospital_id, p.user_id, ?, ?, ? FROM patients p
              WHERE p.hospital_id = ? AND p.id = ? AND p.user_id IS NOT NULL`,
          )
          .bind(uuid(), tokenId, `Token ${token.number} has been called`, t, key.hospitalId, token.patient_id),
      );
    }
    await db.batch(statements);
    return ok((await this.token(queueId, tokenId))!);
  }

  /** Calls the next arrived patient: emergencies first, then lowest number. */
  next(key: QueueKey, actor: string): Promise<QueueResult> {
    return this.locked(async () => {
      const queue = await this.queueRow(key);
      if (queue.status === 'paused') return fail(409, 'Resume the queue first');
      const candidate = await this.env.DB.prepare(
        `SELECT id FROM queue_tokens WHERE queue_id = ? AND status = 'waiting' ORDER BY priority DESC, number LIMIT 1`,
      )
        .bind(queue.id)
        .first<{ id: string }>();
      if (!candidate) return fail(409, 'No arrived patients are waiting');
      return this.apply(key, queue.id, candidate.id, 'call', actor);
    });
  }

  setPaused(key: QueueKey, paused: boolean, actor: string): Promise<QueueResult<{ status: string }>> {
    return this.locked(async () => {
      const queue = await this.queueRow(key);
      const status = paused ? 'paused' : 'open';
      await this.env.DB.batch([
        this.env.DB.prepare('UPDATE queues SET status = ?, updated_at = ? WHERE id = ?').bind(status, now(), queue.id),
        this.event(key, queue.id, null, actor, paused ? 'paused' : 'resumed'),
      ]);
      return ok({ status });
    });
  }
}
