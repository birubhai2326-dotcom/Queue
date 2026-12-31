-- Hospital Queue, Phase 1 schema. Ids are UUID text. Times are UTC ISO 8601.
-- Tenant tables carry hospital_id. Composite foreign keys (hospital_id, x_id)
-- make the database reject links that cross hospitals.

CREATE TABLE roles (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL
);
INSERT INTO roles (name, description) VALUES
  ('super_admin', 'Controls the whole platform'),
  ('hospital_admin', 'Manages one hospital'),
  ('doctor', 'Sees own schedule and queue'),
  ('patient', 'Sees own profile and tokens');

CREATE TABLE hospitals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kathmandu',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_super_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE hospital_members (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL REFERENCES roles(name) CHECK (role IN ('hospital_admin','doctor')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, user_id),
  UNIQUE (hospital_id, id)
);
CREATE INDEX idx_members_user ON hospital_members(user_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL REFERENCES roles(name),
  hospital_id TEXT REFERENCES hospitals(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE patients (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  user_id TEXT REFERENCES users(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  date_of_birth TEXT,
  gender TEXT CHECK (gender IN ('female','male','other')),
  address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, user_id)
);
CREATE INDEX idx_patients_search ON patients(hospital_id, name);
CREATE INDEX idx_patients_phone ON patients(hospital_id, phone);

CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  name TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  available INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, name)
);

CREATE TABLE doctors (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  member_id TEXT NOT NULL,
  name TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '',
  room_id TEXT,
  daily_capacity INTEGER NOT NULL DEFAULT 40 CHECK (daily_capacity > 0),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, member_id),
  FOREIGN KEY (hospital_id, member_id) REFERENCES hospital_members(hospital_id, id),
  FOREIGN KEY (hospital_id, room_id) REFERENCES rooms(hospital_id, id)
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  token_prefix TEXT NOT NULL DEFAULT 'A',
  token_limit INTEGER NOT NULL DEFAULT 50 CHECK (token_limit > 0),
  home_booking INTEGER NOT NULL DEFAULT 1,
  qr_enabled INTEGER NOT NULL DEFAULT 0,
  join_code TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, name)
);

CREATE TABLE service_rooms (
  hospital_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  PRIMARY KEY (service_id, room_id),
  FOREIGN KEY (hospital_id, service_id) REFERENCES services(hospital_id, id),
  FOREIGN KEY (hospital_id, room_id) REFERENCES rooms(hospital_id, id)
);

CREATE TABLE doctor_services (
  hospital_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  PRIMARY KEY (doctor_id, service_id),
  FOREIGN KEY (hospital_id, doctor_id) REFERENCES doctors(hospital_id, id),
  FOREIGN KEY (hospital_id, service_id) REFERENCES services(hospital_id, id)
);
CREATE INDEX idx_doctor_services_service ON doctor_services(hospital_id, service_id);

CREATE TABLE doctor_schedules (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  UNIQUE (doctor_id, weekday, start_time),
  FOREIGN KEY (hospital_id, doctor_id) REFERENCES doctors(hospital_id, id)
);

CREATE TABLE queues (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  doctor_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  service_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paused')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (hospital_id, doctor_id, service_id, service_date),
  FOREIGN KEY (hospital_id, doctor_id) REFERENCES doctors(hospital_id, id),
  FOREIGN KEY (hospital_id, service_id) REFERENCES services(hospital_id, id)
);
CREATE INDEX idx_queues_date ON queues(hospital_id, service_date);

CREATE TABLE queue_tokens (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL,
  queue_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('booked','waiting','called','completed','skipped','no_show','cancelled')),
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority IN (0,1)),
  source TEXT NOT NULL CHECK (source IN ('web','qr','walk_in')),
  idempotency_key TEXT NOT NULL,
  arrived_at TEXT,
  called_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (hospital_id, id),
  UNIQUE (queue_id, number),
  UNIQUE (queue_id, idempotency_key),
  FOREIGN KEY (hospital_id, queue_id) REFERENCES queues(hospital_id, id),
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients(hospital_id, id)
);
-- A patient holds at most one live token per queue.
CREATE UNIQUE INDEX idx_tokens_one_live ON queue_tokens(queue_id, patient_id)
  WHERE status IN ('booked','waiting','called','skipped');
CREATE INDEX idx_tokens_queue ON queue_tokens(queue_id, status);
CREATE INDEX idx_tokens_patient ON queue_tokens(hospital_id, patient_id);

CREATE TABLE queue_events (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL,
  queue_id TEXT NOT NULL,
  token_id TEXT,
  actor_user_id TEXT REFERENCES users(id),
  type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (hospital_id, queue_id) REFERENCES queues(hospital_id, id)
);
CREATE INDEX idx_events_queue ON queue_events(queue_id, created_at);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  hospital_id TEXT NOT NULL REFERENCES hospitals(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  token_id TEXT,
  message TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  hospital_id TEXT REFERENCES hospitals(id),
  actor_user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  target_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_hospital ON audit_logs(hospital_id, created_at);
