// NTPL Attendance Manager - Express + Supabase (Postgres) backend
// Run:  npm install && npm start
// Env (see .env.example): SUPABASE_URL, SUPABASE_SERVICE_KEY, optional APP_PIN, PORT
const express = require('express');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const PORT = process.env.PORT || 3000;
const APP_PIN = process.env.APP_PIN || '';
const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_KEY. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
// service_role key: server-side ONLY. Never put it in public/index.html.
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const DEFAULT_SETTINGS = { shiftStart: '09:30', graceMin: 10, workHours: 8 };
const str = v => (v === undefined || v === null ? '' : String(v));
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = s => /^\d{4}-\d{2}$/.test(s);
const rowOut = r => ({ empId: r.emp_id, date: r.date, status: r.status, in: r.in_time, out: r.out_time, remarks: r.remarks });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const ok = (r) => { if (r.error) throw r.error; return r.data; };

// Supabase caps responses at 1000 rows; page through
async function fetchAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = ok(await build().range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}
const empList = () => fetchAll(() => sb.from('employees').select('id,name,supervisor').order('seq').order('id'));
const empExists = async id => !!ok(await sb.from('employees').select('id').eq('id', id).maybeSingle());

async function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const { key, value } of ok(await sb.from('settings').select('key,value'))) { try { s[key] = JSON.parse(value); } catch (e) {} }
  return s;
}
async function saveSettings(input) {
  const s = input || {};
  const out = {
    shiftStart: /^\d{2}:\d{2}$/.test(str(s.shiftStart)) ? s.shiftStart : DEFAULT_SETTINGS.shiftStart,
    graceMin: Number.isFinite(+s.graceMin) ? +s.graceMin : DEFAULT_SETTINGS.graceMin,
    workHours: Number.isFinite(+s.workHours) ? +s.workHours : DEFAULT_SETTINGS.workHours
  };
  ok(await sb.from('settings').upsert(Object.entries(out).map(([key, v]) => ({ key, value: JSON.stringify(v) }))));
  return out;
}

// merge a patch into one record; delete the row if it ends up empty
async function patchRecord(empId, date, patch) {
  const cur = ok(await sb.from('records').select('status,in_time,out_time,remarks').eq('emp_id', empId).eq('date', date).maybeSingle())
    || { status: '', in_time: '', out_time: '', remarks: '' };
  const n = {
    status: 'status' in patch ? str(patch.status) : cur.status,
    in_time: 'in' in patch ? str(patch.in) : cur.in_time,
    out_time: 'out' in patch ? str(patch.out) : cur.out_time,
    remarks: 'remarks' in patch ? str(patch.remarks) : cur.remarks
  };
  if (!n.status && !n.in_time && !n.out_time && !n.remarks) ok(await sb.from('records').delete().eq('emp_id', empId).eq('date', date));
  else ok(await sb.from('records').upsert({ emp_id: empId, date, ...n }));
}

const app = express();
app.use(express.json({ limit: '25mb' }));

// async handler wrapper -> JSON errors
const h = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => {
  console.error(e);
  res.status(500).json({ error: e.message || 'Server error' });
});

// Optional PIN protection (set APP_PIN env var)
app.use('/api', (req, res, next) => {
  if (!APP_PIN || req.get('x-app-pin') === APP_PIN) return next();
  res.status(401).json({ error: 'PIN required' });
});

app.get('/api/health', h(async (req, res) => { ok(await sb.from('settings').select('key').limit(1)); res.json({ ok: true }); }));

// ---- employees
app.get('/api/employees', h(async (req, res) => res.json(await empList())));
app.post('/api/employees', h(async (req, res) => {
  const e = req.body || {};
  const id = str(e.id).trim();
  if (!id) return bad(res, 'Employee ID is required');
  if (await empExists(id)) return bad(res, 'Employee ID already exists', 409);
  const row = { id, name: str(e.name).trim(), supervisor: str(e.supervisor).trim() };
  ok(await sb.from('employees').insert(row));
  res.status(201).json(row);
}));
app.put('/api/employees/:id', h(async (req, res) => {
  const oldId = req.params.id, e = req.body || {};
  if (!(await empExists(oldId))) return bad(res, 'Employee not found', 404);
  const id = str(e.id).trim() || oldId;
  if (id !== oldId && await empExists(id)) return bad(res, 'Employee ID already exists', 409);
  const row = { id, name: str(e.name).trim(), supervisor: str(e.supervisor).trim() };
  ok(await sb.from('employees').update(row).eq('id', oldId));   // records follow via ON UPDATE CASCADE
  res.json(row);
}));
app.delete('/api/employees/:id', h(async (req, res) => {
  ok(await sb.from('employees').delete().eq('id', req.params.id));  // records go via ON DELETE CASCADE
  res.status(204).end();
}));

// ---- records
app.get('/api/records', h(async (req, res) => {
  const m = str(req.query.month);
  if (!isMonth(m)) return bad(res, 'month=YYYY-MM required');
  const rows = await fetchAll(() => sb.from('records').select('emp_id,date,status,in_time,out_time,remarks').like('date', m + '-%').order('date').order('emp_id'));
  res.json(rows.map(rowOut));
}));
app.delete('/api/records', h(async (req, res) => {
  const m = str(req.query.month);
  if (!isMonth(m)) return bad(res, 'month=YYYY-MM required');
  ok(await sb.from('records').delete().like('date', m + '-%'));
  res.status(204).end();
}));
app.put('/api/records/:empId/:date', h(async (req, res) => {
  const { empId, date } = req.params;
  if (!isDate(date)) return bad(res, 'Invalid date');
  if (!(await empExists(empId))) return bad(res, 'Employee not found', 404);
  await patchRecord(empId, date, req.body || {});
  res.json({ ok: true });
}));
app.post('/api/records/bulk', h(async (req, res) => {
  const { items, status, onlyEmpty } = req.body || {};
  if (!Array.isArray(items)) return bad(res, 'items required');
  const valid = items.filter(it => it && isDate(str(it.date)) && str(it.empId));
  if (valid.length) {
    const ids = new Set((await empList()).map(e => e.id));
    const dates = [...new Set(valid.map(i => i.date))];
    const existing = await fetchAll(() => sb.from('records').select('emp_id,date,status,in_time,out_time,remarks').in('date', dates));
    const byKey = new Map(existing.map(r => [r.emp_id + '|' + r.date, r]));
    const upserts = [], deletes = [];
    for (const it of valid) {
      if (!ids.has(str(it.empId))) continue;
      const cur = byKey.get(it.empId + '|' + it.date);
      if (onlyEmpty && cur && cur.status) continue;
      const n = { emp_id: it.empId, date: it.date, status: str(status), in_time: cur ? cur.in_time : '', out_time: cur ? cur.out_time : '', remarks: cur ? cur.remarks : '' };
      if (!n.status && !n.in_time && !n.out_time && !n.remarks) deletes.push(it); else upserts.push(n);
    }
    for (let i = 0; i < upserts.length; i += 500) ok(await sb.from('records').upsert(upserts.slice(i, i + 500)));
    for (const d of deletes) ok(await sb.from('records').delete().eq('emp_id', d.empId).eq('date', d.date));
  }
  res.json({ ok: true });
}));

// ---- settings
app.get('/api/settings', h(async (req, res) => res.json(await getSettings())));
app.put('/api/settings', h(async (req, res) => res.json(await saveSettings(req.body))));

// ---- backup / restore
app.get('/api/backup', h(async (req, res) => {
  const records = {};
  for (const r of await fetchAll(() => sb.from('records').select('emp_id,date,status,in_time,out_time,remarks').order('date').order('emp_id')))
    records[r.emp_id + '_' + r.date] = { status: r.status, in: r.in_time, out: r.out_time, remarks: r.remarks };
  res.json({ version: 1, exportedAt: new Date().toISOString(), settings: await getSettings(), employees: await empList(), records });
}));
app.post('/api/restore', h(async (req, res) => {
  const { employees, records, settings } = req.body || {};
  if (!Array.isArray(employees) || !records || typeof records !== 'object') return bad(res, 'Invalid backup');
  ok(await sb.rpc('restore_backup', { p_employees: employees, p_records: records, p_settings: settings || null }));
  res.json({ ok: true });
}));

app.use('/api', (req, res) => bad(res, 'Not found', 404));

// Kill any stale service worker / cache from older versions of the page
app.get('/sw.js', (req, res) => {
  res.set({ 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
  res.send(`self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for(const c of await self.clients.matchAll()) c.navigate(c.url);
})()));`);
});

app.use(express.static(path.join(__dirname, 'public'), { setHeaders: res => res.set('Cache-Control', 'no-store') }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`NTPL Attendance running on http://localhost:${PORT}  (Supabase: ${SUPABASE_URL})`));
