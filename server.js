'use strict';
// Сервер таблицы лидеров для «Тап-Империи». Без зависимостей, нужен только Node.js.
// Запуск: node server.js   (порт можно сменить: PORT=9000 node server.js)
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8787;
const DB_FILE = path.join(__dirname, 'leaders.json');
const PAGE = path.join(__dirname, 'index.html');
const MAX_PLAYERS = 5000;

let players = {};
try { players = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { /* первый запуск */ }

let dirty = false;
function flush() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(players));
    fs.renameSync(DB_FILE + '.tmp', DB_FILE);
  } catch (e) {
    console.error('Не удалось сохранить таблицу:', e.message);
    dirty = true;
  }
}
setInterval(flush, 5000);
['SIGINT', 'SIGTERM'].forEach(function (s) { process.on(s, function () { flush(); process.exit(0); }); });

// не больше 90 запросов в минуту с одного адреса
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(function (t) { return now - t < 60000; });
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 90;
}
setInterval(function () { hits.clear(); }, 300000);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Expose-Headers': 'Date, Age',
  'Cache-Control': 'no-store'
};
function send(res, code, obj) {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS));
  res.end(JSON.stringify(obj));
}
function cleanName(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
}

const server = http.createServer(function (req, res) {
  const url = new URL(req.url, 'http://localhost');
  const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';

  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return fs.readFile(PAGE, function (err, buf) {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Положите index.html рядом с server.js'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
  }

  if (url.pathname === '/api/ping') return send(res, 200, { ok: true, app: 'tap-empire', t: Date.now() });

  if (limited(ip)) return send(res, 429, { error: 'too many requests' });

  if (req.method === 'GET' && url.pathname === '/api/leaders') {
    const list = Object.keys(players).map(function (id) {
      const p = players[id];
      return { id: id, name: p.name, score: p.score, rank: p.rank, pph: p.pph };
    }).sort(function (a, b) { return b.score - a.score; }).slice(0, 50);
    return send(res, 200, { leaders: list });
  }

  if (req.method === 'POST' && url.pathname === '/api/score') {
    let body = '';
    let tooBig = false;
    req.on('data', function (c) {
      body += c;
      if (body.length > 2048) { tooBig = true; req.destroy(); }
    });
    req.on('end', function () {
      if (tooBig) return;
      let j;
      try { j = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'bad json' }); }
      const id = String(j.id || ''), key = String(j.key || '');
      const name = cleanName(j.name);
      const score = Math.floor(Number(j.score));
      const rank = Math.floor(Number(j.rank));
      const pph = Math.floor(Number(j.pph));
      if (!/^[0-9a-f]{16}$/.test(id) || !/^[0-9a-f]{32}$/.test(key)) return send(res, 400, { error: 'bad id' });
      if (!name) return send(res, 400, { error: 'bad name' });
      if (!isFinite(score) || score < 0 || score > 1e15) return send(res, 400, { error: 'bad score' });
      const hash = crypto.createHash('sha256').update(key).digest('hex');
      const cur = players[id];
      if (cur && cur.k !== hash) return send(res, 403, { error: 'wrong key' });
      if (!cur && Object.keys(players).length >= MAX_PLAYERS) return send(res, 507, { error: 'full' });
      players[id] = {
        k: hash,
        name: name,
        score: score,
        rank: rank >= 0 && rank <= 5 ? rank : 0,
        pph: isFinite(pph) && pph >= 0 && pph < 1e12 ? pph : 0,
        t: Date.now()
      };
      dirty = true;
      return send(res, 200, { ok: true });
    });
    return;
  }

  send(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('Тап-Империя: сервер запущен на порту ' + PORT);
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(function (n) {
    (nets[n] || []).forEach(function (a) {
      if (a.family === 'IPv4' && !a.internal) console.log('  В этой Wi-Fi сети откройте: http://' + a.address + ':' + PORT);
    });
  });
});
