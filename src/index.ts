import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv } from './env';
import { HttpError } from './lib/util';
import { admin } from './routes/admin';
import { auth } from './routes/auth';
import { doctor } from './routes/doctor';
import { patient } from './routes/patient';
import { platform } from './routes/platform';
import { publicApi } from './routes/public';

export { AuthDO } from './do/auth';
export { QueueDO } from './do/queue';

const app = new Hono<AppEnv>();

app.use('/api/*', secureHeaders());
app.use('/api/*', bodyLimit({ maxSize: 32 * 1024 }));
app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

app.route('/api/auth', auth);
app.route('/api/public', publicApi);
app.route('/api/patient', patient);
app.route('/api/admin', admin);
app.route('/api/doctor', doctor);
app.route('/api/platform', platform);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((error, c) => {
  if (error instanceof HttpError) return c.json({ error: error.message }, error.status);
  console.error(error);
  return c.json({ error: 'Something went wrong. Try again' }, 500);
});

export default app;
