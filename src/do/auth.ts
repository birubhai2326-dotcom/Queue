import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';

// Password hashing runs here because a Durable Object has a far larger CPU
// budget than a Worker request. One object per email also gives an exact,
// serialized count of failed logins.

const ITERATIONS = 100_000; // Workers runtime upper limit for PBKDF2
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((x) => parseInt(x, 16)));

async function derive(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export class AuthDO extends DurableObject<Env> {
  async hash(password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2$${ITERATIONS}$${hex(salt)}$${await derive(password, salt, ITERATIONS)}`;
  }

  /** Checks a password and counts failures. `stored` is null for unknown accounts. */
  async verify(password: string, stored: string | null): Promise<'ok' | 'bad' | 'locked'> {
    const state = (await this.ctx.storage.get<{ n: number; until: number }>('failures')) ?? { n: 0, until: 0 };
    if (state.until > Date.now()) return 'locked';

    // Hash even for unknown accounts so response time does not reveal them.
    const [, iterations, salt, expected] = (stored ?? `pbkdf2$${ITERATIONS}$${'00'.repeat(16)}$`).split('$');
    const actual = await derive(password, unhex(salt), Number(iterations));
    const enc = new TextEncoder();
    const match =
      expected.length === actual.length && crypto.subtle.timingSafeEqual(enc.encode(actual), enc.encode(expected));

    if (match) {
      await this.ctx.storage.delete('failures');
      return 'ok';
    }
    const n = (state.until ? 0 : state.n) + 1;
    await this.ctx.storage.put('failures', { n, until: n >= MAX_FAILURES ? Date.now() + LOCK_MS : 0 });
    return 'bad';
  }

  /** Fixed-window limiter. Returns false once `limit` calls happen inside the window. */
  async allow(limit: number, windowMs: number): Promise<boolean> {
    const current = await this.ctx.storage.get<{ n: number; reset: number }>('window');
    const window = current && current.reset > Date.now() ? current : { n: 0, reset: Date.now() + windowMs };
    window.n += 1;
    await this.ctx.storage.put('window', window);
    return window.n <= limit;
  }
}
