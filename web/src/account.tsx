import { useState } from 'react';
import { api, Form, setAccount } from './api';

/** Patient sign in and registration, shown in place so booking resumes after. */
export function SignIn({ heading }: { heading: string }) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <h1>{creating ? 'Create a patient account' : heading}</h1>
      <Form key={String(creating)} label={creating ? 'Create account' : 'Sign in'} submit={async (v) => {
        const session = await api(creating ? '/auth/patient/register' : '/auth/patient/login', 'POST', v);
        setAccount({ token: session.token, role: 'patient', name: session.name });
      }}>
        {creating && <label>Your name<input name="name" required autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password
          <input name="password" type="password" required minLength={creating ? 10 : 1} autoComplete={creating ? 'new-password' : 'current-password'} />
        </label>
      </Form>
      <div className="actions">
        <button onClick={() => setCreating(!creating)}>{creating ? 'I already have an account' : 'Create an account'}</button>
      </div>
    </>
  );
}
