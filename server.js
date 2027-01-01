// NTPL Attendance Manager - Express + SQLite backend
// Run:  npm install && npm start     (optional: APP_PIN=1234 PORT=3000 DB_FILE=./data/attendance.db)
const express = require('express');
const { DatabaseSync } = require('node:sqlite');   // built into Node 22.5+ (no npm install / compiler needed)
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const APP_PIN = process.env.APP_PIN || '';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'attendance.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.transaction = fn => () => {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
};
db.exec(`
  CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', supervisor TEXT NOT NULL DEFAULT '',
    seq INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS records (
    emp_id TEXT NOT NULL, date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '', in_time TEXT NOT NULL DEFAULT '',
    out_time TEXT NOT NULL DEFAULT '', remarks TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (emp_id, date)
  );
  CREATE INDEX IF NOT EXISTS idx_records_date ON records(date);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const DEFAULT_SETTINGS = { shiftStart: '09:30', graceMin: 10, workHours: 8 };
const q = {
  empList: db.prepare('SELECT id, name, supervisor FROM employees ORDER BY seq, id'),
  empGet: db.prepare('SELECT id FROM employees WHERE id = ?'),
  empIns: db.prepare('INSERT INTO employees (id, name, supervisor, seq) VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq),0)+1 FROM employees))'),
  empUpd: db.prepare('UPDATE employees SET id = ?, name = ?, supervisor = ? WHERE id = ?'),
  empDel: db.prepare('DELETE FROM employees WHERE id = ?'),
  recMoveEmp: db.prepare('UPDATE records SET emp_id = ? WHERE emp_id = ?'),
  recDelEmp: db.prepare('DELETE FROM records WHERE emp_id = ?'),
  recMonth: db.prepare("SELECT emp_id, date, status, in_time, out_time, remarks FROM records WHERE date LIKE ? || '-%'"),
  recGet: db.prepare('SELECT status, in_time, out_time, remarks FROM records WHERE emp_id = ? AND date = ?'),
  recUp: db.prepare(`INSERT INTO records (emp_id, date, status, in_time, out_time, remarks) VALUES (?,?,?,?,?,?)
                     ON CONFLICT(emp_id, date) DO UPDATE SET status=excluded.status, in_time=excluded.in_time,
                     out_time=excluded.out_time, remarks=excluded.remarks`),
  recDel: db.prepare('DELETE FROM records WHERE emp_id = ? AND date = ?'),
  recClearMonth: db.prepare("DELETE FROM records WHERE date LIKE ? || '-%'"),
  recAll: db.prepare('SELECT emp_id, date, status, in_time, out_time, remarks FROM records'),
  recWipe: db.prepare('DELETE FROM records'),
  empWipe: db.prepare('DELETE FROM employees'),
  setGet: db.prepare('SELECT key, value FROM settings'),
  setUp: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
};

const str = v => (v === undefined || v === null ? '' : String(v));
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = s => /^\d{4}-\d{2}$/.test(s);
const rowOut = r => ({ empId: r.emp_id, date: r.date, status: r.status, in: r.in_time, out: r.out_time, remarks: r.remarks });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const { key, value } of q.setGet.all()) { try { s[key] = JSON.parse(value); } catch (e) {} }
  return s;
}
function saveSettings(input) {
  const s = input || {};
  const out = {
    shiftStart: /^\d{2}:\d{2}$/.test(str(s.shiftStart)) ? s.shiftStart : DEFAULT_SETTINGS.shiftStart,
    graceMin: Number.isFinite(+s.graceMin) ? +s.graceMin : DEFAULT_SETTINGS.graceMin,
    workHours: Number.isFinite(+s.workHours) ? +s.workHours : DEFAULT_SETTINGS.workHours
  };
  for (const k of Object.keys(out)) q.setUp.run(k, JSON.stringify(out[k]));
  return out;
}

// merge a patch into one record; delete the row if it ends up empty
function patchRecord(empId, date, patch) {
  const cur = q.recGet.get(empId, date) || { status: '', in_time: '', out_time: '', remarks: '' };
  const n = {
    status: 'status' in patch ? str(patch.status) : cur.status,
    in_time: 'in' in patch ? str(patch.in) : cur.in_time,
    out_time: 'out' in patch ? str(patch.out) : cur.out_time,
    remarks: 'remarks' in patch ? str(patch.remarks) : cur.remarks
  };
  if (!n.status && !n.in_time && !n.out_time && !n.remarks) q.recDel.run(empId, date);
  else q.recUp.run(empId, date, n.status, n.in_time, n.out_time, n.remarks);
}

const app = express();
app.use(express.json({ limit: '25mb' }));

// Optional PIN protection (set APP_PIN env var)
app.use('/api', (req, res, next) => {
  if (!APP_PIN || req.get('x-app-pin') === APP_PIN) return next();
  res.status(401).json({ error: 'PIN required' });
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---- employees
app.get('/api/employees', (req, res) => res.json(q.empList.all()));
app.post('/api/employees', (req, res) => {
  const e = req.body || {};
  const id = str(e.id).trim();
  if (!id) return bad(res, 'Employee ID is required');
  if (q.empGet.get(id)) return bad(res, 'Employee ID already exists', 409);
  q.empIns.run(id, str(e.name).trim(), str(e.supervisor).trim());
  res.status(201).json({ id, name: str(e.name).trim(), supervisor: str(e.supervisor).trim() });
});
app.put('/api/employees/:id', (req, res) => {
  const oldId = req.params.id, e = req.body || {};
  if (!q.empGet.get(oldId)) return bad(res, 'Employee not found', 404);
  const id = str(e.id).trim() || oldId;
  if (id !== oldId && q.empGet.get(id)) return bad(res, 'Employee ID already exists', 409);
  db.transaction(() => {
    q.empUpd.run(id, str(e.name).trim(), str(e.supervisor).trim(), oldId);
    if (id !== oldId) q.recMoveEmp.run(id, oldId);
  })();
  res.json({ id, name: str(e.name).trim(), supervisor: str(e.supervisor).trim() });
});
app.delete('/api/employees/:id', (req, res) => {
  db.transaction(() => { q.recDelEmp.run(req.params.id); q.empDel.run(req.params.id); })();
  res.status(204).end();
});

// ---- records
app.get('/api/records', (req, res) => {
  if (!isMonth(str(req.query.month))) return bad(res, 'month=YYYY-MM required');
  res.json(q.recMonth.all(req.query.month).map(rowOut));
});
app.delete('/api/records', (req, res) => {
  if (!isMonth(str(req.query.month))) return bad(res, 'month=YYYY-MM required');
  q.recClearMonth.run(req.query.month);
  res.status(204).end();
});
app.put('/api/records/:empId/:date', (req, res) => {
  const { empId, date } = req.params;
  if (!isDate(date)) return bad(res, 'Invalid date');
  if (!q.empGet.get(empId)) return bad(res, 'Employee not found', 404);
  patchRecord(empId, date, req.body || {});
  res.json({ ok: true });
});
app.post('/api/records/bulk', (req, res) => {
  const { items, status, onlyEmpty } = req.body || {};
  if (!Array.isArray(items)) return bad(res, 'items required');
  db.transaction(() => {
    for (const it of items) {
      if (!it || !isDate(str(it.date)) || !q.empGet.get(str(it.empId))) continue;
      const cur = q.recGet.get(it.empId, it.date);
      if (onlyEmpty && cur && cur.status) continue;
      patchRecord(it.empId, it.date, { status: str(status) });
    }
  })();
  res.json({ ok: true });
});

// ---- settings
app.get('/api/settings', (req, res) => res.json(getSettings()));
app.put('/api/settings', (req, res) => res.json(saveSettings(req.body)));

// ---- backup / restore
app.get('/api/backup', (req, res) => {
  const records = {};
  for (const r of q.recAll.all()) records[r.emp_id + '_' + r.date] = { status: r.status, in: r.in_time, out: r.out_time, remarks: r.remarks };
  res.json({ version: 1, exportedAt: new Date().toISOString(), settings: getSettings(), employees: q.empList.all(), records });
});
app.post('/api/restore', (req, res) => {
  const { employees, records, settings } = req.body || {};
  if (!Array.isArray(employees) || !records || typeof records !== 'object') return bad(res, 'Invalid backup');
  db.transaction(() => {
    q.recWipe.run(); q.empWipe.run();
    for (const e of employees) {
      const id = str(e && e.id).trim();
      if (id && !q.empGet.get(id)) q.empIns.run(id, str(e.name).trim(), str(e.supervisor).trim());
    }
    for (const [k, v] of Object.entries(records)) {
      const date = k.slice(-10), empId = k.slice(0, -11);
      if (!isDate(date) || !q.empGet.get(empId) || !v) continue;
      q.recUp.run(empId, date, str(v.status), str(v.in), str(v.out), str(v.remarks));
    }
    if (settings) saveSettings(settings);
  })();
  res.json({ ok: true });
});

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

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: res => res.set('Cache-Control', 'no-store')
}));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`NTPL Attendance running on http://localhost:${PORT}  (DB: ${DB_FILE})`));
