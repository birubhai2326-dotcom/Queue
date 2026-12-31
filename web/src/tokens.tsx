import { useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { account, api, State, STATUS, useLoad } from './api';
import { SignIn } from './account';

const code = (t: any) => `${t.token_prefix}-${String(t.number).padStart(2, '0')}`;

export function Tokens() {
  const signedIn = account()?.role === 'patient';
  const { data, error, reload } = useLoad<any[]>(signedIn ? '/patient/tokens' : null);
  if (!signedIn) return <SignIn heading="Sign in to see your tokens" />;
  return (
    <>
      <h1>My tokens</h1>
      <State data={data} error={error} retry={reload} />
      {data?.length === 0 && <p>You have no bookings yet. <Link to="/">Find a hospital</Link></p>}
      {!!data?.length && (
        <ul className="list">
          {data.map((t) => (
            <li key={t.id}>
              <Link to={`/tokens/${t.id}`}>{code(t)} · {t.service_name}
                <span className="muted">{t.date} · {t.doctor_name}, {t.hospital_name} · {t.status.replace('_', ' ')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Token() {
  const { tokenId } = useParams();
  const justBooked = !!useLocation().state?.justBooked;
  const signedIn = account()?.role === 'patient';
  const { data: t, error, reload } = useLoad<any>(signedIn ? `/patient/tokens/${tokenId}` : null, 10_000);
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState('');
  if (!signedIn) return <SignIn heading="Sign in to see this token" />;
  if (!t) return <State data={t} error={error} retry={reload} />;
  const live = ['booked', 'waiting', 'skipped'].includes(t.status);
  return (
    <>
      <h1>{justBooked ? 'Booking confirmed' : 'Your token'}</h1>
      <div className="slip">
        <div>
          <div className="number">{code(t)}</div>
          <p role="status">{STATUS[t.status]}</p>
        </div>
        {(t.status === 'booked' || t.status === 'waiting') && (
          <div className="stats">
            <span className="muted">Now serving<strong>{t.current_number ? code({ ...t, number: t.current_number }) : 'None'}</strong></span>
            <span className="muted">Ahead of you<strong>{t.ahead}</strong></span>
          </div>
        )}
        <div>
          <p>{t.hospital_name}<br />{t.service_name} with {t.doctor_name}{t.room_name ? `, ${t.room_name}` : ''}<br />{t.date} · {t.patient_name}</p>
        </div>
      </div>
      {t.queue_status === 'paused' && <p>The queue is paused for now.</p>}
      {(error || failed) && <p className="error" role="alert">{error || failed}</p>}
      <p className="muted">This page updates every 10 seconds.</p>
      {live && <div className="actions"><button className="danger" onClick={() => dialog.current?.showModal()}>Cancel token</button></div>}
      <dialog ref={dialog}>
        <p>Cancel token {code(t)}? You lose this place in line.</p>
        <div className="actions">
          <button onClick={() => dialog.current?.close()}>Keep token</button>
          <button className="danger" onClick={async () => {
            dialog.current?.close();
            try { await api(`/patient/tokens/${t.id}/cancel`, 'POST'); setFailed(''); await reload(); }
            catch (e) { setFailed((e as Error).message); }
          }}>Cancel token</button>
        </div>
      </dialog>
    </>
  );
}
