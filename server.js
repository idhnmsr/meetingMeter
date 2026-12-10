const http = require('node:http');
const { existsSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const { networkInterfaces } = require('node:os');
const { join } = require('node:path');
const QRCode = require('qrcode');

const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const archive = join(__dirname, 'meeting-meter.zip');
const annualWorkingHours = 2080;
const token = () => randomBytes(18).toString('base64url');
const send = (res, status, data, type = 'application/json') => {
  res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'});
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
};

async function body(req) {
  let input = '';
  for await (const chunk of req) {
    input += chunk;
    if (input.length > 4096) throw new Error('Request is too large.');
  }
  return JSON.parse(input || '{}');
}

function annualSalary(data, {allowZero = false} = {}) {
  // Keep the original API field in annual units for older clients.
  const monthly = Object.hasOwn(data, 'monthlySalary');
  const value = monthly ? data.monthlySalary : data.salary;
  if (allowZero && value === 0) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e10) {
    throw new Error('Enter a salary greater than 0 and no more than 10 billion.');
  }
  return monthly ? value * 12 : value;
}

function accrue(room, now) {
  if (room.started === null) return;
  const seconds = Math.max(0, (now - room.started) / 1000);
  room.elapsed += seconds;
  room.cost += seconds * room.rate / 3600;
  room.started = now;
}

function updateRate(room) {
  room.rate = (room.hostSalary + [...room.guests.values()].reduce((sum, amount) => sum + amount, 0)) / annualWorkingHours;
}

function view(room, now) {
  const extra = room.started === null ? 0 : Math.max(0, (now - room.started) / 1000);
  return { id: room.id, currency: room.currency, downloadable: existsSync(archive), guests: room.guests.size, hostIncluded: room.hostSalary > 0,
    status: room.status, hourly: room.rate, elapsed: room.elapsed + extra, cost: room.cost + extra * room.rate / 3600 };
}

const pages = {
  '/': ['index.html','text/html; charset=utf-8'],
  '/style.css': ['style.css','text/css'],
  '/app.js': ['app.js','text/javascript'],
  '/manifest.webmanifest': ['manifest.webmanifest','application/manifest+json'],
  '/dm-sans.woff2': ['dm-sans.woff2','font/woff2'],
  '/space-grotesk.woff2': ['space-grotesk.woff2','font/woff2'],
  '/icon.png': ['icon.png','image/png'],
  '/icon-small.png': ['icon-small.png','image/png']
};

function invite(req, id) {
  const host = new URL('http://' + req.headers.host);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
  if (local) {
    const addresses = Object.values(networkInterfaces()).flat();
    const lan = addresses.find(item => item.family === 'IPv4' && !item.internal);
    if (lan) host.hostname = lan.address;
  }
  if (req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' || host.hostname.endsWith('.preview.chatgpt.site')) host.protocol = 'https:';
  return new URL('/join/' + id, process.env.PUBLIC_ORIGIN || host).href;
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (req.method === 'GET' && path === '/download') {
      const data = await readFile(archive);
      res.setHeader('Content-Disposition', 'attachment; filename="meeting-meter.zip"');
      return send(res, 200, data, 'application/zip');
    }
    const page = pages[path] || (/^\/join\/[\w-]+$/.test(path) && pages['/']);
    if (req.method === 'GET' && page) return send(res, 200, await readFile(join(__dirname, 'public', page[0])), page[1]);
    if (req.method === 'POST' && path === '/api/rooms') {
      const room = {id:token(), key:token(), guests:new Map(), hostSalary:0, currency:'USD', status:'ready', started:null, elapsed:0, cost:0, rate:0};
      rooms.set(room.id, room);
      return send(res, 201, {...view(room, Date.now()), key:room.key});
    }
    const match = /^\/api\/rooms\/([\w-]+)(?:\/([a-z]+))?$/.exec(path);
    const room = match && rooms.get(match[1]);
    if (!room) return send(res, 404, {error:'This meeting is unavailable. Ask your host for a new link.'});
    const action = match[2];
    if (req.method === 'GET' && action === 'join') return send(res, 200, {currency:room.currency, status:room.status});
    const isHost = req.headers.authorization === 'Bearer ' + room.key;
    if (req.method === 'GET' && isHost) {
      if (action === 'qr') {
        const link = invite(req, room.id);
        return send(res, 200, {link, image:await QRCode.toDataURL(link, {width:240, margin:2, errorCorrectionLevel:'M'})});
      }
      return send(res, 200, view(room, Date.now()));
    }
    if (req.method !== 'POST') return send(res, 405, {error:'Method unavailable.'});
    if (action !== 'join' && !isHost) return send(res, 403, {error:'Host access required.'});
    const data = await body(req);
    const now = Date.now();
    if (room.status === 'finished') throw new Error('This meeting has ended.');
    if (action === 'join') {
      if (data.currency !== room.currency) throw new Error('The meeting currency changed. Reload this page before submitting.');
      const amount = annualSalary(data);
      const guest = room.guests.has(data.guest) ? data.guest : token();
      accrue(room, now);
      room.guests.set(guest, amount);
      updateRate(room);
      return send(res, 200, {guest});
    }
    if (action === 'salary') {
      const amount = annualSalary(data, {allowZero: true});
      accrue(room, now);
      room.hostSalary = amount;
      updateRate(room);
    } else if (action === 'currency') {
      if (room.status !== 'ready' || room.guests.size || room.hostSalary) throw new Error('Currency is locked after a salary is added or the timer starts.');
      if (!['USD','EUR','GBP','CAD','AUD','INR','JPY','SGD'].includes(data.currency)) throw new Error('Choose a supported currency.');
      room.currency = data.currency;
    } else if (action === 'start') {
      if (room.started === null) room.started = now;
      room.status = 'running';
    } else if (action === 'pause' || action === 'finish') {
      accrue(room, now);
      room.started = null;
      room.status = action === 'finish' ? 'finished' : 'paused';
      if (action === 'finish') {
        room.guests = new Map([...room.guests.keys()].map(key => [key, 0]));
        room.hostSalary = Number(room.hostSalary > 0);
      }
    } else return send(res, 404, {error:'Unknown action.'});
    return send(res, 200, view(room, now));
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, {error:'File unavailable.'});
    return send(res, 400, {error:err instanceof SyntaxError ? 'Invalid request.' : err.message});
  }
}).listen(port, '0.0.0.0', () => console.log('Meeting Meter is running at http://localhost:' + port));
