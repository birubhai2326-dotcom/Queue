import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { account, api, Form, State, useLoad } from './api';
import { SignIn } from './account';

export function Hospitals() {
  const { data, error, reload } = useLoad<any[]>('/public/hospitals');
  return (
    <>
      <h1>Book your hospital token</h1>
      <p>Choose a hospital, pick a doctor and date, then follow your place in line from your phone.</p>
      <State data={data} error={error} retry={reload} />
      {data?.length === 0 && <p>No hospitals are taking bookings yet.</p>}
      {!!data?.length && (
        <ul className="list">
          {data.map((h) => <li key={h.id}><Link to={`/hospital/${h.id}`}>{h.name}<span className="muted">{h.address}</span></Link></li>)}
        </ul>
      )}
    </>
  );
}

export function Hospital() {
  const { hospitalId } = useParams();
  const { data, error, reload } = useLoad<any>(`/public/hospitals/${hospitalId}`);
  if (!data) return <State data={data} error={error} retry={reload} />;
  return (
    <>
      <h1>{data.name}</h1>
      <p>{data.address} · <a href={`tel:${data.phone}`}>{data.phone}</a></p>
      {data.about && <p>{data.about}</p>}
      <h2>Choose a service</h2>
      {data.services.length === 0 && <p>This hospital has not added services yet.</p>}
      {!!data.services.length && (
        <ul className="list">
          {data.services.map((s: any) => (
            <li key={s.id}>
              {s.home_booking
                ? <Link to={`/hospital/${hospitalId}/service/${s.id}`}>{s.name}<span className="muted">{s.description}</span></Link>
                : <div className="row">{s.name}<span className="muted">Scan the QR code at the hospital to join this queue</span></div>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Doctors() {
  const { hospitalId, serviceId } = useParams();
  const { data, error, reload } = useLoad<any[]>(`/public/hospitals/${hospitalId}/services/${serviceId}/doctors`);
  return (
    <>
      <h1>Choose a doctor</h1>
      <State data={data} error={error} retry={reload} />
      {data?.length === 0 && <p>No doctor is available for this service.</p>}
      {!!data?.length && (
        <ul className="list">
          {data.map((d) => (
            <li key={d.id}>
              <Link to={`/book/${hospitalId}/${serviceId}/${d.id}`}>{d.name}<span className="muted">{d.department}</span></Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Book() {
  const { hospitalId, serviceId, doctorId } = useParams();
  const dates = useLoad<{ date: string; hours: string }[]>(`/public/hospitals/${hospitalId}/doctors/${doctorId}/dates`);
  if (!dates.data) return <State data={dates.data} error={dates.error} retry={dates.reload} />;
  if (!dates.data.length) return <p>This doctor has no dates open in the next 30 days.</p>;
  return <BookingForm ids={{ hospitalId: hospitalId!, serviceId: serviceId!, doctorId: doctorId! }} dates={dates.data} />;
}

export function Join() {
  const { code } = useParams();
  const service = useLoad<any>(`/public/join/${code}`);
  const doctors = useLoad<any[]>(service.data ? `/public/hospitals/${service.data.hospital_id}/services/${service.data.service_id}/doctors` : null);
  const [doctorId, setDoctorId] = useState('');
  if (!service.data) return <State data={service.data} error={service.error} retry={service.reload} />;
  if (!doctors.data) return <State data={doctors.data} error={doctors.error} retry={doctors.reload} />;
  const s = service.data;
  const chosen = doctorId || doctors.data[0]?.id;
  if (!chosen) return <p>No doctor is available for this service today.</p>;
  return (
    <>
      <p>{s.hospital_name} · {s.service_name}</p>
      <label>Doctor
        <select value={chosen} onChange={(e) => setDoctorId(e.target.value)}>
          {doctors.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <BookingForm key={chosen} joinCode={code} ids={{ hospitalId: s.hospital_id, serviceId: s.service_id, doctorId: chosen }}
        dates={[{ date: s.date, hours: 'Today' }]} />
    </>
  );
}

function BookingForm({ ids, dates, joinCode }: {
  ids: { hospitalId: string; serviceId: string; doctorId: string }; dates: { date: string; hours: string }[]; joinCode?: string;
}) {
  const navigate = useNavigate();
  // One key per form, so a retry after a dropped connection returns the same token.
  const key = useRef(crypto.randomUUID());
  const user = account();
  if (user?.role !== 'patient') return <SignIn heading="Sign in to book" />;
  return (
    <>
      <h1>Your details</h1>
      <Form label="Confirm booking" submit={async (v) => {
        const token = await api('/patient/bookings', 'POST', {
          ...ids, date: v.date, joinCode, idempotencyKey: `${key.current}:${v.date}`.slice(-64),
          patient: { name: v.name, phone: v.phone, dateOfBirth: v.dateOfBirth || null, gender: v.gender || null },
        });
        navigate(`/tokens/${token.id}`, { state: { justBooked: true } });
      }}>
        <label>Date
          <select name="date" required>{dates.map((d) => <option key={d.date} value={d.date}>{d.date} ({d.hours})</option>)}</select>
        </label>
        <label>Patient name<input name="name" required defaultValue={user.name} autoComplete="name" /></label>
        <label>Phone<input name="phone" required type="tel" autoComplete="tel" /></label>
        <label>Date of birth (optional)<input name="dateOfBirth" type="date" /></label>
        <label>Gender (optional)
          <select name="gender"><option value="">Prefer not to say</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></select>
        </label>
      </Form>
    </>
  );
}
