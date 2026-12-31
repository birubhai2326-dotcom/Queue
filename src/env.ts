import type { AuthDO } from './do/auth';
import type { QueueDO } from './do/queue';

export interface Env {
  DB: D1Database;
  QUEUE: DurableObjectNamespace<QueueDO>;
  AUTH: DurableObjectNamespace<AuthDO>;
  ASSETS: Fetcher;
  /** Secret. Enables creating the first platform administrator. */
  BOOTSTRAP_TOKEN?: string;
}

export type Role = 'super_admin' | 'hospital_admin' | 'doctor' | 'patient';

export interface Session {
  tokenHash: string;
  userId: string;
  role: Role;
  /** Set from server-side membership at login. Null for patients and super admins. */
  hospitalId: string | null;
}

export type AppEnv = { Bindings: Env; Variables: { session: Session } };
