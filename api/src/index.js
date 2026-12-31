import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { AwsClient } from 'aws4fetch';

// Decimal GB: application quota is independent of the B2 account's plan.
const MAX_FILE = 4_000_000_000;
const MAX_TOTAL = 10_000_000_000;
const PART = 50 * 1024 ** 2; // 50 MiB; safely above S3 multipart minimum.
const app = new Hono();
const fail = (status, message) => { throw new HTTPException(status, { message }); };
const sql = (c, q, ...args) => c.env.DB.prepare(q).bind(...args);
const all = async (c, q, ...args) => (await sql(c, q, ...args).all()).results;
const one = async (c, q, ...args) => (await sql(c, q, ...args).first()) ?? fail(404, 'Not found');
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const enc = s => new TextEncoder().encode(s);
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc(s)));
const pbkdf = async (pw, salt) => hex(await crypto.subtle.deriveBits(
  { name: 'PBKDF2', hash: 'SHA-256', salt: enc(salt), iterations: 100000 },
  await crypto.subtle.importKey('raw', enc(pw), 'PBKDF2', false, ['deriveBits']), 256));

app.use('*', async (c, next) => cors({
  origin: c.env.FRONTEND_ORIGIN || '*',
  allowHeaders: ['authorization', 'content-type', 'x-setup-token'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  maxAge: 86400
})(c, next));
app.onError((e, c) => e instanceof HTTPException ? c.json({ error: e.message }, e.status)
  : (console.error(e), c.json({ error: 'Request failed' }, 500)));

async function addUser(c, role) {
  const { email, password } = await c.req.json();
  if (!email?.includes('@') || !(password?.length >= 10)) fail(400, 'Valid email and 10+ character password required');
  const salt = crypto.randomUUID();
  await sql(c, 'INSERT INTO users(id,email,hash,salt,role) VALUES(?,?,?,?,?)', crypto.randomUUID(),
    email.toLowerCase(), await pbkdf(password, salt), salt, role).run();
  return c.body(null, 201);
}
app.post('/setup', async c => {
  if (!c.env.SETUP_TOKEN || c.req.header('x-setup-token') !== c.env.SETUP_TOKEN) fail(403, 'Forbidden');
  if (await sql(c, 'SELECT 1 FROM users').first()) fail(409, 'Already set up');
  return addUser(c, 'admin');
});
app.post('/login', async c => {
  if (!(await c.env.LOGIN.limit({ key: c.req.header('cf-connecting-ip') ?? 'x' })).success) fail(429, 'Try again later');
  const { email, password } = await c.req.json();
  const u = await sql(c, 'SELECT * FROM users WHERE email=?', String(email).toLowerCase()).first();
  if (!u || u.disabled || await pbkdf(String(password), u.salt) !== u.hash) fail(401, 'Wrong email or password');
  const token = crypto.randomUUID() + crypto.randomUUID();
  await sql(c, 'INSERT INTO sessions VALUES(?,?,?)', await sha(token), u.id, Date.now() + 30 * 864e5).run();
  return c.json({ token, role: u.role });
});

// Backblaze B2 S3-compatible API. B2 credentials are Worker secrets, never browser-visible.
function b2Client(c) {
  return new AwsClient({
    accessKeyId: c.env.B2_ACCESS_KEY_ID,
    secretAccessKey: c.env.B2_SECRET_ACCESS_KEY,
    service: 's3',
    region: c.env.B2_REGION
  });
}
function b2ObjectUrl(c, key) {
  const endpoint = String(c.env.B2_ENDPOINT || `https://s3.${c.env.B2_REGION}.backblazeb2.com`).replace(/\/$/, '');
  return `${endpoint}/${encodeURIComponent(c.env.B2_BUCKET_NAME)}/${key.split('/').map(encodeURIComponent).join('/')}`;
}
async function b2SignedUrl(c, key, params, method) {
  const u = new URL(b2ObjectUrl(c, key));
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, String(v));
  const signed = await b2Client(c).sign(u.toString(), {
    method,
    aws: { signQuery: true, allHeaders: true }
  });
  return signed.url;
}
async function b2Request(c, key, params, init = {}) {
  const u = new URL(b2ObjectUrl(c, key));
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, String(v));
  return b2Client(c).fetch(u.toString(), init);
}
function xmlValue(xml, name) {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match?.[1]?.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>') || '';
}

// Public thumbnails are small files. Worker proxies them from B2 so the bucket can stay private.
app.get('/thumbs/:key', async c => {
  const thumbKey = c.req.param('key');
  const key = `thumbnails/${thumbKey}`;
  const m = await sql(c, 'SELECT thumb_size FROM movies WHERE thumb_key=?', thumbKey).first();
  if (!m) return c.notFound();
  const signed = await b2SignedUrl(c, key, { 'X-Amz-Expires': 3600 }, 'GET');
  const res = await fetch(signed);
  if (!res.ok) return c.notFound();
  return new Response(res.body, { headers: {
    'content-type': res.headers.get('content-type') || 'application/octet-stream',
    'cache-control': 'public,max-age=86400',
    'x-content-type-options': 'nosniff'
  }});
});

app.use('/api/*', async (c, next) => {
  const t = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const u = await sql(c, 'SELECT u.id,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.disabled=0', await sha(t), Date.now()).first();
  if (!u) fail(401, 'Sign in required');
  c.set('user', u);
  await next();
});
app.use('/api/admin/*', async (c, next) => { if (c.get('user').role !== 'admin') fail(403, 'Admins only'); await next(); });

// Reserve quota in D1 before starting a multipart upload. This makes concurrent reservations safe.
app.post('/api/admin/uploads', async c => {
  const { title, size, type } = await c.req.json();
  if (!title?.trim() || !Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE) fail(400, 'Title and a size up to 4 GB required');
  if (!['video/mp4', 'video/webm'].includes(type)) fail(400, 'Only MP4 or WebM');
  if (!c.env.B2_ACCESS_KEY_ID || !c.env.B2_SECRET_ACCESS_KEY || !c.env.B2_BUCKET_NAME || !c.env.B2_REGION) fail(503, 'Backblaze B2 is not configured');
  const id = crypto.randomUUID(), ext = type === 'video/mp4' ? 'mp4' : 'webm', key = `movies/${id}.${ext}`;
  const r = await sql(c, `INSERT INTO upload_reservations(id,title,storage_key,file_size) SELECT ?,?,?,?
    WHERE (SELECT COALESCE(SUM(file_size),0) FROM movies)+(SELECT COALESCE(SUM(file_size),0) FROM upload_reservations)+? <= ?`,
    id, title.trim(), key, size, size, MAX_TOTAL).run();
  if (!r.meta.changes) fail(409, 'Not enough movie storage. The 10 GB application limit would be exceeded.');
  try {
    const res = await b2Request(c, key, { uploads: '' }, { method: 'POST' });
    const xml = await res.text();
    if (!res.ok) throw new Error(`B2 could not start multipart upload (${res.status}): ${xml.slice(0, 300)}`);
    const uploadId = xmlValue(xml, 'UploadId');
    if (!uploadId) throw new Error('Backblaze B2 did not return a multipart upload ID');
    await sql(c, 'UPDATE upload_reservations SET upload_id=? WHERE id=?', uploadId, id).run();
  } catch (e) {
    await sql(c, 'DELETE FROM upload_reservations WHERE id=?', id).run();
    throw e;
  }
  return c.json({ id, partSize: PART, parts: Math.ceil(size / PART) });
});
const reservation = c => one(c, 'SELECT * FROM upload_reservations WHERE id=?', c.req.param('id'));
async function listParts(c, r) {
  const res = await b2Request(c, r.storage_key, { uploadId: r.upload_id }, { method: 'GET' });
  const xml = await res.text();
  if (!res.ok) fail(409, 'Upload expired or unavailable in B2; discard it and start again');
  const parts = [...xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(([, p]) => {
    const value = name => p.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];
    return { n: Number(value('PartNumber')), etag: value('ETag'), size: Number(value('Size')) };
  });
  return parts.filter(p => Number.isInteger(p.n) && p.n > 0 && p.etag && Number.isFinite(p.size));
}
app.get('/api/admin/uploads', async c => c.json(await all(c, 'SELECT id,title,file_size,created_at FROM upload_reservations ORDER BY created_at')));
app.get('/api/admin/uploads/:id', async c => {
  const r = await reservation(c);
  return c.json({ size: r.file_size, partSize: PART, done: (await listParts(c, r)).map(p => p.n) });
});
app.get('/api/admin/uploads/:id/parts/:n', async c => {
  const r = await reservation(c), n = Number(c.req.param('n')), count = Math.ceil(r.file_size / PART);
  if (!Number.isInteger(n) || n < 1 || n > count) fail(400, 'Bad part number');
  // Do not sign Content-Length: browsers cannot set that forbidden request header themselves.
  return c.json({ url: await b2SignedUrl(c, r.storage_key, {
    partNumber: n, uploadId: r.upload_id, 'X-Amz-Expires': 3600
  }, 'PUT') });
});
app.post('/api/admin/uploads/:id/complete', async c => {
  const r = await reservation(c);
  let head = await b2Request(c, r.storage_key, {}, { method: 'HEAD' });
  if (!head.ok) {
    const parts = await listParts(c, r);
    if (parts.length !== Math.ceil(r.file_size / PART) || parts.reduce((s, p) => s + p.size, 0) !== r.file_size) fail(409, 'Upload incomplete');
    parts.sort((a, b) => a.n - b.n);
    if (parts.some((p, i) => p.n !== i + 1)) fail(409, 'Upload parts are not sequential');
    const xml = `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${parts.map(p => `<Part><ETag>${p.etag}</ETag><PartNumber>${p.n}</PartNumber></Part>`).join('')}</CompleteMultipartUpload>`;
    const res = await b2Request(c, r.storage_key, { uploadId: r.upload_id }, {
      method: 'POST', headers: { 'content-type': 'application/xml' }, body: xml
    });
    const result = await res.text();
    if (!res.ok || /<Error>/.test(result)) fail(502, `Backblaze B2 could not complete the upload: ${result.slice(0, 250)}`);
    head = await b2Request(c, r.storage_key, {}, { method: 'HEAD' });
  }
  const actualSize = Number(head.headers.get('content-length'));
  if (!head.ok || actualSize !== r.file_size) fail(409, 'Uploaded file size does not match the reserved size');
  await c.env.DB.batch([
    sql(c, 'INSERT INTO movies(id,title,storage_key,file_size) SELECT id,title,storage_key,file_size FROM upload_reservations WHERE id=?', r.id),
    sql(c, 'DELETE FROM upload_reservations WHERE id=?', r.id)
  ]);
  return c.json({ id: r.id });
});
async function release(env, r) {
  if (r.upload_id) {
    const endpoint = String(env.B2_ENDPOINT || `https://s3.${env.B2_REGION}.backblazeb2.com`).replace(/\/$/, '');
    const objectUrl = `${endpoint}/${encodeURIComponent(env.B2_BUCKET_NAME)}/${r.storage_key.split('/').map(encodeURIComponent).join('/')}`;
    const client = new AwsClient({ accessKeyId: env.B2_ACCESS_KEY_ID, secretAccessKey: env.B2_SECRET_ACCESS_KEY, service: 's3', region: env.B2_REGION });
    await client.fetch(`${objectUrl}?uploadId=${encodeURIComponent(r.upload_id)}`, { method: 'DELETE' }).catch(() => {});
  }
  const endpoint = String(env.B2_ENDPOINT || `https://s3.${env.B2_REGION}.backblazeb2.com`).replace(/\/$/, '');
  const objectUrl = `${endpoint}/${encodeURIComponent(env.B2_BUCKET_NAME)}/${r.storage_key.split('/').map(encodeURIComponent).join('/')}`;
  const client = new AwsClient({ accessKeyId: env.B2_ACCESS_KEY_ID, secretAccessKey: env.B2_SECRET_ACCESS_KEY, service: 's3', region: env.B2_REGION });
  await client.fetch(objectUrl, { method: 'DELETE' }).catch(() => {});
  await env.DB.prepare('DELETE FROM upload_reservations WHERE id=?').bind(r.id).run();
}
app.delete('/api/admin/uploads/:id', async c => { await release(c.env, await reservation(c)); return c.body(null, 204); });

const PUBLIC = 'id,title,description,thumb_key,duration,category_id,release_year,language';
app.get('/api/movies', async c => {
  const { q = '', category_id = '', page = 0 } = c.req.query();
  return c.json(await all(c, `SELECT ${PUBLIC} FROM movies WHERE is_published=1 AND title LIKE ? AND (?='' OR category_id=?)
    ORDER BY created_at DESC LIMIT 24 OFFSET ?`, `%${q}%`, category_id, category_id, Math.max(0, parseInt(page) || 0) * 24));
});
app.get('/api/movies/:id/play', async c => {
  const m = await one(c, 'SELECT * FROM movies WHERE id=?', c.req.param('id'));
  if (!m.is_published && c.get('user').role !== 'admin') fail(404, 'Not found');
  const h = await sql(c, 'SELECT position FROM watch_history WHERE user_id=? AND movie_id=?', c.get('user').id, m.id).first();
  return c.json({ url: await b2SignedUrl(c, m.storage_key, { 'X-Amz-Expires': 21600 }, 'GET'), position: h?.position ?? 0 });
});
app.put('/api/movies/:id/progress', async c => {
  const { position, duration } = await c.req.json(), a = [c.get('user').id, c.req.param('id')];
  if (duration > 0 && position / duration > 0.95) await sql(c, 'DELETE FROM watch_history WHERE user_id=? AND movie_id=?', ...a).run();
  else await sql(c, `INSERT INTO watch_history(user_id,movie_id,position) VALUES(?,?,?) ON CONFLICT(user_id,movie_id)
    DO UPDATE SET position=excluded.position,last_watched_at=CURRENT_TIMESTAMP`, ...a, Math.max(0, Math.floor(position) || 0)).run();
  return c.body(null, 204);
});
app.get('/api/continue', async c => c.json(await all(c, `SELECT m.id,m.title,m.thumb_key,h.position FROM watch_history h
  JOIN movies m ON m.id=h.movie_id WHERE h.user_id=? AND m.is_published=1 ORDER BY h.last_watched_at DESC LIMIT 20`, c.get('user').id)));
app.get('/api/live', async c => c.json(await all(c, "SELECT * FROM live_streams WHERE is_active=1 AND status!='ended' ORDER BY scheduled_start")));
app.get('/api/categories', async c => c.json(await all(c, 'SELECT * FROM categories ORDER BY name')));

app.get('/api/admin/storage', async c => {
  const movies = await all(c, 'SELECT * FROM movies ORDER BY created_at DESC');
  const used = movies.reduce((s, m) => s + m.file_size, 0);
  const { r: reserved } = await one(c, 'SELECT COALESCE(SUM(file_size),0) r FROM upload_reservations');
  return c.json({ movies, used, reserved, remaining: MAX_TOTAL - used - reserved, thumbnails: movies.reduce((s, m) => s + (m.thumb_size || 0), 0), limit: MAX_TOTAL });
});
app.put('/api/admin/movies/:id/thumbnail', async c => {
  const type = c.req.header('content-type'), length = Number(c.req.header('content-length'));
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(type) || !(length > 0 && length <= 1e6)) fail(400, 'JPEG, PNG or WebP up to 1 MB');
  const m = await one(c, 'SELECT * FROM movies WHERE id=?', c.req.param('id')), key = crypto.randomUUID();
  const res = await b2Request(c, `thumbnails/${key}`, {}, { method: 'PUT', headers: { 'content-type': type }, body: await c.req.arrayBuffer() });
  if (!res.ok) fail(502, 'Could not upload thumbnail to Backblaze B2');
  await sql(c, 'UPDATE movies SET thumb_key=?,thumb_size=? WHERE id=?', key, length, m.id).run();
  if (m.thumb_key) await b2Request(c, `thumbnails/${m.thumb_key}`, {}, { method: 'DELETE' });
  return c.json({ key });
});
app.delete('/api/admin/movies/:id', async c => {
  const m = await one(c, 'SELECT * FROM movies WHERE id=?', c.req.param('id'));
  await b2Request(c, m.storage_key, {}, { method: 'DELETE' });
  if (m.thumb_key) await b2Request(c, `thumbnails/${m.thumb_key}`, {}, { method: 'DELETE' });
  await sql(c, 'DELETE FROM movies WHERE id=?', m.id).run();
  return c.body(null, 204);
});

function crud(path, table, cols, create = true) {
  const read = async c => {
    const b = await c.req.json();
    if (b.stream_url !== undefined && !/^https?:\/\//i.test(b.stream_url)) fail(400, 'Stream URL must be http(s)');
    const k = cols.filter(k => b[k] !== undefined);
    if (!k.length) fail(400, 'Nothing to save');
    return [k, k.map(x => typeof b[x] === 'boolean' ? +b[x] : b[x])];
  };
  app.patch(`${path}/:id`, async c => {
    const [k, v] = await read(c);
    await sql(c, `UPDATE ${table} SET ${k.map(x => x + '=?')} WHERE id=?`, ...v, c.req.param('id')).run();
    return c.body(null, 204);
  });
  if (!create) return;
  app.get(path, async c => c.json(await all(c, `SELECT * FROM ${table}`)));
  app.post(path, async c => {
    const [k, v] = await read(c), id = crypto.randomUUID();
    await sql(c, `INSERT INTO ${table}(id,${k}) VALUES(?,${k.map(() => '?')})`, id, ...v).run();
    return c.json({ id }, 201);
  });
  app.delete(`${path}/:id`, async c => { await sql(c, `DELETE FROM ${table} WHERE id=?`, c.req.param('id')).run(); return c.body(null, 204); });
}
crud('/api/admin/movies', 'movies', ['title','description','category_id','release_year','language','is_published','duration'], false);
crud('/api/admin/live', 'live_streams', ['title','description','thumbnail_url','stream_url','stream_type','category_id','event_name','tournament','team_1','team_2','scheduled_start','status','is_active']);
crud('/api/admin/categories', 'categories', ['name','description']);
app.get('/api/admin/users', async c => c.json(await all(c, 'SELECT id,email,role,disabled,created_at FROM users')));
app.post('/api/admin/users', c => addUser(c, 'user'));
app.patch('/api/admin/users/:id', async c => {
  const { role, disabled } = await c.req.json(), id = c.req.param('id');
  if (id === c.get('user').id) fail(400, 'You cannot change your own account');
  await sql(c, 'UPDATE users SET role=COALESCE(?,role), disabled=COALESCE(?,disabled) WHERE id=?', role ?? null, disabled === undefined ? null : +disabled, id).run();
  return c.body(null, 204);
});

export default {
  fetch: app.fetch,
  async scheduled(_, env) {
    const { results } = await env.DB.prepare("SELECT * FROM upload_reservations WHERE created_at < datetime('now','-6 days')").all();
    for (const r of results) await release(env, r);
    await env.DB.prepare('DELETE FROM sessions WHERE expires<?').bind(Date.now()).run();
  }
};
