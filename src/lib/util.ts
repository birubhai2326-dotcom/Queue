import type { Context } from 'hono';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 429, message: string) {
    super(message);
  }
}

export const now = () => new Date().toISOString();
export const uuid = () => crypto.randomUUID();

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const raw = await c.req.json().catch(() => {
    throw new HttpError(400, 'Request body must be JSON');
  });
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new HttpError(400, `${issue.path.join('.') || 'body'}: ${issue.message}`);
  }
  return parsed.data;
}

/** Today's date (YYYY-MM-DD) in a hospital's timezone. */
export function today(timeZone: string, at = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export const isUniqueViolation = (error: unknown) => String(error).includes('UNIQUE constraint failed');

export const zText = (max = 120) => z.string().trim().min(1).max(max);
export const zEmail = z.string().trim().toLowerCase().pipe(z.email().max(200));
export const zPassword = z.string().min(10, 'Use at least 10 characters').max(128);
export const zPhone = z.string().trim().regex(/^\+?[0-9 -]{7,20}$/, 'Enter a valid phone number');
export const zDate = z.iso.date();
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
export const zId = z.uuid();
