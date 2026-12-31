import { useState } from 'react';
import { account, api, Form, setAccount, State, useLoad } from './api';

export function RegisterHospital() {
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <>
        <h1>Registration received</h1>
        <p>A platform administrator will review it. You can sign in to the Queue staff app now and set up rooms, services and doctors. Patients see the hospital after approval.</p>
      </>
    );
  }
  return (
    <>
      <h1>Register your hospital</h1>
      <Form label="Register hospital" submit={async (v) => { await api('/auth/hospitals/register', 'POST', v); setDone(true); }}>
        <label>Hospital name<input name="hospitalName" required /></label>
        <label>Address<input name="address" required /></label>
        <label>Hospital phone<input name="phone" type="tel" required /></label>
        <label>Administrator name<input name="adminName" required autoComplete="name" /></label>
        <label>Administrator email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password (10 characters or more)<input name="password" type="password" minLength={10} required autoComplete="new-password" /></label>
      </Form>
    </>
  );
}

export function Platform() {
  const signedIn = account()?.role === 'super_admin';
  const [setup, setSetup] = useState(false);
  const { data, error, reload } = useLoad<any[]>(signedIn ? '/platform/hospitals' : null);
  const [failed, setFailed] = useState('');

  if (!signedIn) {
    return (
      <>
        <h1>{setup ? 'First-time platform setup' : 'Platform administrator'}</h1>
        <Form key={String(setup)} label={setup ? 'Create administrator' : 'Sign in'} submit={async (v) => {
          if (setup) await api('/auth/platform/bootstrap', 'POST', v);
          const s = await api('/auth/platform/login', 'POST', { email: v.email, password: v.password });
          setAccount({ token: s.token, role: 'super_admin', name: s.name });
        }}>
          {setup && <label>Setup token<input name="token" type="password" required /></label>}
          {setup && <label>Your name<input name="name" required /></label>}
          <label>Email<input name="email" type="email" required /></label>
          <label>Password<input name="password" type="password" required minLength={setup ? 10 : 1} /></label>
        </Form>
        <div className="actions"><button onClick={() => setSetup(!setup)}>{setup ? 'Back to sign in' : 'First-time setup'}</button></div>
      </>
    );
  }

  const change = async (h: any, status: 'active' | 'suspended') => {
    if (status === 'suspended' && !confirm(`Suspend ${h.name}? Its staff are signed out and patients can no longer book.`)) return;
    try { await api(`/platform/hospitals/${h.id}/status`, 'PUT', { status }); setFailed(''); await reload(); }
    catch (e) { setFailed((e as Error).message); }
  };
  return (
    <>
      <h1>Hospitals</h1>
      <State data={data} error={error} retry={reload} />
      {failed && <p className="error" role="alert">{failed}</p>}
      {data?.length === 0 && <p>No hospital has registered yet.</p>}
      {!!data?.length && (
        <ul className="list">
          {data.map((h) => (
            <li key={h.id}>
              <div className="row">
                {h.name}<span className="muted">{h.address} · {h.phone} · {h.status}</span>
                <span className="actions">
                  {h.status !== 'active' && <button onClick={() => change(h, 'active')}>Approve</button>}
                  {h.status !== 'suspended' && <button className="danger" onClick={() => change(h, 'suspended')}>Suspend</button>}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
