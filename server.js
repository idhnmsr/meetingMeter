const http = require('node:http');
const { existsSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { randomBytes, randomInt } = require('node:crypto');
const { networkInterfaces } = require('node:os');
const { join } = require('node:path');
const QRCode = require('qrcode');
const analytics = require('./analytics');
const { currencies, exchangeRates } = require('./exchange');

const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const archive = join(__dirname, 'meeting-meter.zip');
const annualWorkingHours = 52 * 44;
const minimumGuests = 4;
const sampleMonthlySalaries = [2300, 3200, 4100, 5200, 6400, 7800, 9200, 10800, 12600, 15000];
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

function annualSalary(data) {
  // Keep the original API field in annual units for older clients.
  const monthly = Object.hasOwn(data, 'monthlySalary');
  const value = monthly ? data.monthlySalary : data.salary;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e10) {
    throw new Error('Enter a salary greater than 0 and no more than 10 billion.');
  }
  return monthly ? value * 12 : value;
}

function accrue(room, now) {
  if (room.started === null) return;
  const seconds = Math.max(0, (now - room.started) / 1000);
  room.elapsed += seconds;
  room.cost += seconds * (room.rate ?? 0) / 3600;
  room.started = now;
}

function view(room, now) {
  const extra = room.started === null ? 0 : Math.max(0, (now - room.started) / 1000);
  const cost = (room.cost + extra * (room.rate ?? 0) / 3600) * room.costMultiplier;
  const precision = ['JPY', 'VND'].includes(room.currency) ? 0 : 2;
  return {
    id: room.id, currency: room.currency, downloadable: existsSync(archive), guests: room.guests,
    minimumGuests, sample: room.sample, status: room.status, elapsed: room.elapsed + extra,
    cost: room.rate === null ? null : Number(cost.toFixed(precision))
  };
}

const pages = {
  '/': ['index.html','text/html; charset=utf-8'],
  '/room': ['index.html','text/html; charset=utf-8'],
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
    if (path === analytics.dashboardPath) return await analytics.serve(req, res, send);
    if (req.method === 'GET' && path === '/download') {
      const data = await readFile(archive);
      res.setHeader('Content-Disposition', 'attachment; filename="meeting-meter.zip"');
      return send(res, 200, data, 'application/zip');
    }
    const page = pages[path] || (/^\/join\/[\w-]+$/.test(path) && pages['/']);
    if (req.method === 'GET' && page) {
      const content = await readFile(join(__dirname, 'public', page[0]));
      if (page[0] === 'index.html') analytics.record('views', req);
      return send(res, 200, content, page[1]);
    }
    if (req.method === 'POST' && path === '/api/rooms') {
      const room = {id:token(), key:token(), guests:0, submissions:new Set(), resultWaiters:new Map(), guestAnnualTotal:0, sample:false, currency:'USD', status:'ready', started:null, elapsed:0, cost:0, rate:null, costMultiplier:randomInt(9500, 10501) / 10000};
      rooms.set(room.id, room);
      analytics.record('created', req);
      return send(res, 201, {...view(room, Date.now()), key:room.key});
    }
    const match = /^\/api\/rooms\/([\w-]+)(?:\/([a-z]+))?$/.exec(path);
    const room = match && rooms.get(match[1]);
    if (!room) return send(res, 404, {error:'This meeting is unavailable. Ask your host for a new link.'});
    const action = match[2];
    if (req.method === 'GET' && action === 'join') return send(res, 200, {currency:room.currency, status:room.status, sample:room.sample});
    const isHost = req.headers.authorization === 'Bearer ' + room.key;
    if (req.method === 'GET' && isHost) {
      if (action === 'qr') {
        const link = invite(req, room.id);
        return send(res, 200, {link, image:await QRCode.toDataURL(link, {width:240, margin:2, errorCorrectionLevel:'M'})});
      }
      return send(res, 200, view(room, Date.now()));
    }
    if (req.method !== 'POST') return send(res, 405, {error:'Method unavailable.'});
    if (action !== 'join' && action !== 'result' && !isHost) return send(res, 403, {error:'Host access required.'});
    const data = await body(req);
    if (rooms.get(room.id) !== room) return send(res, 404, {error:'This meeting has closed.'});
    const now = Date.now();
    if (action === 'finish') {
      const {currency, cost, elapsed} = view(room, now);
      const summary = {currency, cost};
      rooms.delete(room.id);
      if (!room.sample && room.status !== 'ready') analytics.record('completed', req);
      for (const waiter of room.resultWaiters.values()) send(waiter, 200, {summary});
      room.resultWaiters.clear();
      return send(res, 200, {summary, elapsed, downloadable:existsSync(archive)});
    }
    if (action === 'result') {
      if (!room.submissions.has(data.submission)) {
        return send(res, 403, {error:'A salary submission is required to receive the result.'});
      }
      if (room.resultWaiters.has(data.submission)) {
        return send(res, 409, {error:'Already waiting for the result.'});
      }
      room.resultWaiters.set(data.submission, res);
      const timeout = setTimeout(() => {
        room.resultWaiters.delete(data.submission);
        send(res, 200, {pending:true});
      }, 20000);
      res.once('close', () => {
        clearTimeout(timeout);
        if (room.resultWaiters.get(data.submission) === res) room.resultWaiters.delete(data.submission);
      });
      return;
    }
    if (action === 'join') {
      if (typeof data.submission !== 'string' || !/^[a-f0-9]{32}$/.test(data.submission)) {
        throw new Error('Reload this page before submitting.');
      }
      if (room.submissions.has(data.submission)) return send(res, 200, {accepted:true});
      if (room.sample) throw new Error('This sample room only uses mock salaries.');
      if (room.status !== 'ready') throw new Error('Salary entries closed when the timer started.');
      if (!Object.hasOwn(data, 'salaryCurrency') && data.currency !== room.currency) {
        throw new Error('The meeting currency changed. Reload this page before submitting.');
      }
      const currency = data.salaryCurrency ?? data.currency;
      if (!currencies.includes(currency)) throw new Error('Choose a supported salary currency.');
      const amount = annualSalary(data);
      if (currency !== room.currency && !room.exchangeRates) {
        const rates = await exchangeRates();
        if (rooms.get(room.id) !== room) return send(res, 404, {error:'This meeting has closed.'});
        if (room.submissions.has(data.submission)) return send(res, 200, {accepted:true});
        if (room.sample) throw new Error('This sample room only uses mock salaries.');
        if (room.status !== 'ready') throw new Error('Salary entries closed when the timer started.');
        room.exchangeRates ??= rates;
      }
      const converted = currency === room.currency ? amount : amount * room.exchangeRates[room.currency] / room.exchangeRates[currency];
      room.guestAnnualTotal += converted;
      room.submissions.add(data.submission);
      room.guests++;
      return send(res, 200, {accepted:true});
    }
    if (action === 'sample') {
      if (room.status !== 'ready' || room.guests) throw new Error('Sample data requires an empty room.');
      room.sample = true;
      room.guests = sampleMonthlySalaries.length;
      room.guestAnnualTotal = sampleMonthlySalaries.reduce((total, amount) => total + amount * 12, 0);
    } else if (action === 'currency') {
      if (room.status !== 'ready' || room.guests) throw new Error('Currency is locked after a salary is added or the timer starts.');
      if (!currencies.includes(data.currency)) throw new Error('Choose a supported currency.');
      room.currency = data.currency;
    } else if (action === 'start') {
      if (room.status === 'ready') {
        if (!room.sample) analytics.record('started', req);
        // Release one fixed group total so individual submissions cannot be observed as deltas.
        if (room.guests >= minimumGuests) {
          room.rate = room.guestAnnualTotal / annualWorkingHours;
        }
        delete room.guestAnnualTotal;
      }
      if (room.started === null) room.started = now;
      room.status = 'running';
    } else if (action === 'pause') {
      if (room.status !== 'running') throw new Error('Start the timer before pausing.');
      accrue(room, now);
      room.started = null;
      room.status = 'paused';
    } else return send(res, 404, {error:'Unknown action.'});
    return send(res, 200, view(room, now));
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, {error:'File unavailable.'});
    return send(res, 400, {error:err instanceof SyntaxError ? 'Invalid request.' : err.message});
  }
}).listen(port, '0.0.0.0', () => console.log('Meeting Meter is running at http://localhost:' + port));
