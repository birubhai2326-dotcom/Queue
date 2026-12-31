import { useCallback, useEffect, useState } from 'react';

export interface Account { token: string; role: 'patient' | 'super_admin'; name: string }

const KEY = 'queue.session';
export const account = (): Account | null => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; }
};
export function setAccount(value: Account | null) {
  try { value ? localStorage.setItem(KEY, JSON.stringify(value)) : localStorage.removeItem(KEY); } catch { /* storage blocked */ }
  dispatchEvent(new Event('account'));
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const session = account();
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(session ? { authorization: `Bearer ${session.token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new ApiError(0, 'No connection. Check your internet and try again'); });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    if (res.status === 401 && session) setAccount(null);
    throw new ApiError(res.status, data.error ?? 'Something went wrong. Try again');
  }
  return data as T;
}

/** Loads a GET endpoint, optionally refreshing while the page is visible. */
export function useLoad<T>(path: string | null, refreshMs = 0) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!path) return;
    try { setData(await api<T>(path)); setError(''); } catch (e) { setError((e as Error).message); }
  }, [path]);
  useEffect(() => {
    setData(undefined);
    void load();
    if (!refreshMs) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);
  return { data, error, reload: load };
}

export function State({ data, error, retry }: { data: unknown; error: string; retry: () => void }) {
  if (error) return <p className="error" role="alert">{error} <button onClick={retry}>Retry</button></p>;
  return data === undefined ? <p className="muted" role="status">Loading</p> : null;
}

/** A form that disables itself while submitting and shows the server's error. */
export function Form({ submit, label, children }: {
  submit: (values: Record<string, string>) => Promise<unknown>; label: string; children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
      setBusy(true); setError('');
      try { await submit(values); } catch (e) { setError((e as Error).message); }
      setBusy(false);
    }}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Please wait' : label}</button>
    </form>
  );
}

export const STATUS: Record<string, string> = {
  booked: 'Booked. Tell the front desk when you arrive', waiting: 'Checked in and waiting', called: 'Your turn now',
  completed: 'Completed', skipped: 'Skipped. Speak to the front desk', no_show: 'Marked as not arrived', cancelled: 'Cancelled',
};
