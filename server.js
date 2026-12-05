'use strict';
/* DSF Daily Input Report - local server (no npm install needed, only Node.js 18+)
   Data layout:  data/YYYY-MM/YYYY-MM-DD/<deviceId>.json   (one human-readable file per person per day)
   History:      data/_history/<date>/<deviceId>/<timestamp>.json  (safety copies, so nothing is lost by mistake) */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const PORT = +process.env.PORT || 3000;
const ROOT = __dirname;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const HIST = path.join(DATA, '_history');
fs.mkdirSync(DATA, { recursive: true });

const reDate = /^\d{4}-\d{2}-\d{2}$/, reMonth = /^\d{4}-\d{2}$/, reId = /^[A-Za-z0-9_-]{6,64}$/;
const validDate = d => reDate.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const validMonth = m => reMonth.test(m) && +m.slice(5) >= 1 && +m.slice(5) <= 12;

/* ---------- same grouping rule as the web page ---------- */
function groups(l) {
  const m = new Map();
  (l.rows || []).forEach(r => {
    const s = String(r.s || '').trim(), c = String(r.c || '').trim();
    const p = parseInt(String(r.p || '').replace(/[^\d]/g, ''), 10) || 0;
    if (!s && !c && !p) return;
    const k = s.toUpperCase() + '|' + c.toUpperCase(), e = m.get(k) || { s, c, p: 0 };
    e.p += p; m.set(k, e);
  });
  return [...m.values()];
}
function summarize(rec) {
  let total = 0;
  const lines = [];
  (rec.lines || []).forEach(l => {
    const items = groups(l);
    if (!items.length) return;
    const t = items.reduce((a, e) => a + e.p, 0);
    total += t;
    lines.push({ name: String(l.name || '').trim() || 'Line', total: t, items });
  });
  return { total, lines };
}

/* ---------- files ---------- */
const dayDir = date => path.join(DATA, date.slice(0, 7), date);
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
function writeAtomic(f, text) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, f);
}
function clean(body, date, id) {
  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 200).map(l => ({
    name: str(l && l.name, 100),
    rows: (Array.isArray(l && l.rows) ? l.rows : []).slice(0, 2000).map(r => ({ s: str(r && r.s, 100), c: str(r && r.c, 100), p: str(r && r.p, 20) }))
  }));
  const rec = { id, date, name: str(body.name, 100), lines, updatedAt: Number(body.updatedAt) || Date.now() };
  rec.total = summarize(rec).total;
  rec.savedAt = new Date().toISOString();
  return rec;
}
function snapshot(date, id, oldText) {
  const dir = path.join(HIST, date, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, Date.now() + '.json'), oldText);
  const files = fs.readdirSync(dir).sort();
  files.slice(0, Math.max(0, files.length - 100)).forEach(f => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) {} });
}
const lastSnap = new Map();

function saveDay(date, id, body, forceSnap) {
  const f = path.join(dayDir(date), id + '.json');
  const rec = clean(body, date, id);
  let old = null, oldText = null;
  try { oldText = fs.readFileSync(f, 'utf8'); old = JSON.parse(oldText); } catch (e) {}
  if (old && old.updatedAt > rec.updatedAt) return { stale: true };
  if (old) {
    const k = date + '|' + id, now = Date.now();
    // keep a safety copy: when asked, when pcs went down, or at most every 5 minutes
    if (forceSnap || rec.total < (old.total || 0) || now - (lastSnap.get(k) || 0) > 300000) {
      snapshot(date, id, oldText); lastSnap.set(k, now);
    }
  }
  writeAtomic(f, JSON.stringify(rec, null, 1));
  return { ok: true, total: rec.total, savedAt: rec.savedAt };
}

/* ---------- monthly report ---------- */
function monthReport(m) {
  const base = path.join(DATA, m), days = [], byLine = new Map();
  let total = 0, entriesN = 0;
  let dayNames = [];
  try { dayNames = fs.readdirSync(base).filter(validDate).sort(); } catch (e) {}
  dayNames.forEach(d => {
    const entries = [];
    let files = [];
    try { files = fs.readdirSync(path.join(base, d)).filter(x => x.endsWith('.json')); } catch (e) {}
    files.forEach(fn => {
      const rec = readJSON(path.join(base, d, fn));
      if (!rec) return;
      const s = summarize(rec);
      if (!s.lines.length) return;
      entries.push({ id: rec.id, name: rec.name || '', total: s.total, updatedAt: rec.updatedAt, lines: s.lines, raw: { name: rec.name, lines: rec.lines } });
      s.lines.forEach(l => {
        const k = l.name.toUpperCase(), e = byLine.get(k) || { name: l.name, total: 0 };
        e.total += l.total; byLine.set(k, e);
      });
    });
    if (!entries.length) return;
    entries.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const dt = entries.reduce((a, e) => a + e.total, 0);
    total += dt; entriesN += entries.length;
    days.push({ date: d, total: dt, entries });
  });
  const lines = [...byLine.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { month: m, total, days, lines, entries: entriesN };
}
function csv(rep) {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const out = [['Date', 'Prepared by', 'Line', 'Style', 'Color', 'Pcs'].map(q).join(',')];
  rep.days.forEach(d => d.entries.forEach(e => e.lines.forEach(l => l.items.forEach(i =>
    out.push([d.date, e.name, l.name, i.s, i.c, i.p].map(q).join(','))))));
  return '﻿' + out.join('\r\n');
}

/* ---------- http ---------- */
function send(res, code, body, type) {
  const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const ch = [];
    req.on('data', c => { n += c.length; if (n > 2e6) { reject(new Error('too large')); req.destroy(); } else ch.push(c); });
    req.on('end', () => resolve(Buffer.concat(ch).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html'))
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
    if (p === '/api/ping') return send(res, 200, { ok: true });

    let m;
    if ((m = p.match(/^\/api\/day\/([^/]+)\/([^/]+)$/))) {
      const date = m[1], id = m[2];
      if (!validDate(date) || !reId.test(id)) return send(res, 400, { error: 'bad date or id' });
      if (req.method === 'GET') {
        const rec = readJSON(path.join(dayDir(date), id + '.json'));
        return rec ? send(res, 200, rec) : send(res, 404, { error: 'none' });
      }
      if (req.method === 'PUT') {
        let body; try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: 'bad json' }); }
        return send(res, 200, saveDay(date, id, body, u.searchParams.get('snap') === '1'));
      }
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/month\/(\d{4}-\d{2})(\.csv)?$/))) {
      if (!validMonth(m[1])) return send(res, 400, { error: 'bad month' });
      const rep = monthReport(m[1]);
      if (m[2]) {
        res.setHeader('Content-Disposition', 'attachment; filename="DSF-input-' + m[1] + '.csv"');
        return send(res, 200, csv(rep), 'text/csv; charset=utf-8');
      }
      return send(res, 200, rep);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    try { send(res, 500, { error: 'server error' }); } catch (_) {}
  }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('Port ' + PORT + ' is already in use. The server may already be running, or start with a different port:  PORT=3001 node server.js');
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('\nDSF Daily Input Report server is running.\n');
  console.log('  This computer :  http://localhost:' + PORT);
  Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal)
    .forEach(i => console.log('  Phones (same Wi-Fi):  http://' + i.address + ':' + PORT));
  console.log('\nData folder: ' + DATA + '\nKeep this window open. Press Ctrl+C to stop.\n');
});
