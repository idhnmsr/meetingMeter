const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { isIP } = require('node:net');

const dayMs = 86400000;
const windowDays = 30;
const ttl = (windowDays + 1) * 86400;
const dashboardPath = '/owner/analytics';
const counters = ['views', 'created', 'started', 'completed'];
const password = process.env.ANALYTICS_PASSWORD;
const expectedCredential = password?.length >= 24
  ? digest('Basic ' + Buffer.from('owner:' + password).toString('base64'))
  : null;
const remoteUrl = process.env.ANALYTICS_REDIS_URL?.replace(/\/$/, '');
const remoteToken = process.env.ANALYTICS_REDIS_TOKEN;
const remoteConfigured = Boolean(remoteUrl || remoteToken);
const memory = new Map();
let lastStoreWarning = -Infinity;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function authorized(req) {
  return expectedCredential && timingSafeEqual(expectedCredential, digest(req.headers.authorization || ''));
}

function dateKey(offset = 0) {
  return new Date(Date.now() + offset * dayMs).toISOString().slice(0, 10);
}

function ipDigest(req) {
  // Render appends the immediate client to its forwarded chain.
  const forwarded = process.env.RENDER === 'true' ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() : undefined;
  const ip = (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/i, '');
  return isIP(ip) ? createHmac('sha256', password).update('burnrate-visitor-v1:' + ip.toLowerCase()).digest('hex') : null;
}

function keys(day) {
  return [`burnrate:analytics:v1:${day}:counts`, `burnrate:analytics:v1:${day}:visitors`];
}

async function pipeline(commands) {
  if (!remoteToken || !remoteUrl?.startsWith('https://')) throw new Error('Analytics storage is incomplete.');
  const response = await fetch(remoteUrl + '/pipeline', {
    method: 'POST',
    headers: {Authorization:'Bearer ' + remoteToken, 'Content-Type':'application/json'},
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) throw new Error('Analytics storage request failed.');
  const result = await response.json();
  if (result.some(item => item.error)) throw new Error('Analytics storage command failed.');
  return result.map(item => item.result);
}

function pruneMemory() {
  const first = dateKey(1 - windowDays);
  for (const day of memory.keys()) if (day < first) memory.delete(day);
}

function record(event, req) {
  if (!expectedCredential) return;
  const day = dateKey();
  const visitor = event === 'views' ? ipDigest(req) : null;
  if (!remoteConfigured) {
    pruneMemory();
    if (!memory.has(day)) memory.set(day, {counts:{}, visitors:new Set()});
    const entry = memory.get(day);
    entry.counts[event] = (entry.counts[event] ?? 0) + 1;
    if (visitor) entry.visitors.add(visitor);
    return;
  }
  const [counts, visitors] = keys(day);
  const commands = [['HINCRBY', counts, event, 1], ['EXPIRE', counts, ttl]];
  if (visitor) commands.push(['SADD', visitors, visitor], ['EXPIRE', visitors, ttl]);
  void pipeline(commands).catch(() => {
    if (Date.now() - lastStoreWarning >= 60000) {
      lastStoreWarning = Date.now();
      console.warn('Could not record BurnRate analytics.');
    }
  });
}

async function report() {
  const days = Array.from({length:windowDays}, (_, offset) => dateKey(-offset));
  const daily = [];
  const seen = new Set();
  const returning = new Set();
  const commands = days.flatMap(day => {
    const [counts, visitors] = keys(day);
    return [['HMGET', counts, ...counters], ['SMEMBERS', visitors]];
  });
  const results = remoteConfigured ? await pipeline(commands) : null;
  for (const [index, day] of days.entries()) {
    const entry = memory.get(day);
    const counts = results
      ? results[index * 2]
      : counters.map(event => entry?.counts[event]);
    const visitors = results ? results[index * 2 + 1] : entry?.visitors ?? [];
    const [views, created, started, completed] = counts.map(value => Number(value ?? 0));
    let unique = 0;
    for (const visitor of visitors) {
      unique++;
      if (seen.has(visitor)) returning.add(visitor);
      seen.add(visitor);
    }
    daily.push({day, views, created, started, completed, unique});
  }
  const totals = Object.fromEntries(counters.map(event => [event, daily.reduce((sum, row) => sum + row[event], 0)]));
  return {daily, totals, unique:seen.size, returning:returning.size};
}

function dashboard({daily, totals, unique, returning}) {
  const metrics = [
    ['Page visits', totals.views], ['Approx. visitors', unique], ['Returned on another day', returning],
    ['Rooms created', totals.created], ['Meetings started', totals.started], ['Meetings completed', totals.completed]
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>BurnRate Analytics</title><link rel="stylesheet" href="/style.css"></head>
<body><header class="top"><div class="shell bar"><span class="brand">BurnRate</span></div></header>
<main class="shell analytics"><h1>Analytics</h1><p>Last 30 days · UTC</p>
${remoteConfigured ? '' : '<p class="analytics-notice">Temporary counters reset when the server restarts. Connect persistent storage to retain analytics.</p>'}
<dl class="analytics-grid">${metrics.map(([label, value]) => `<div class="card"><dt>${label}</dt><dd>${value.toLocaleString('en')}</dd></div>`).join('')}</dl>
<p>Visits count page loads. Repeat visitors are IP hashes seen on more than one day. Shared networks and changing IP addresses make these estimates approximate. Room counts include all rooms created. Starts and completions exclude sample meetings.</p>
<div class="analytics-table"><table><caption>Daily activity</caption>
<thead><tr><th scope="col">Date</th><th scope="col">Visits</th><th scope="col">Approx. visitors</th><th scope="col">Rooms</th><th scope="col">Started</th><th scope="col">Completed</th></tr></thead>
<tbody>${daily.map(row => `<tr><th scope="row">${row.day}</th><td>${row.views}</td><td>${row.unique}</td><td>${row.created}</td><td>${row.started}</td><td>${row.completed}</td></tr>`).join('')}</tbody></table></div>
</main></body></html>`;
}

async function serve(req, res, send) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  if (!expectedCredential) return send(res, 404, 'Not found.', 'text/plain; charset=utf-8');
  if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'Method unavailable.', 'text/plain; charset=utf-8');
  if (!authorized(req)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="BurnRate Analytics", charset="UTF-8"');
    return send(res, 401, 'Authentication required.', 'text/plain; charset=utf-8');
  }
  try {
    return send(res, 200, dashboard(await report()), 'text/html; charset=utf-8');
  } catch {
    return send(res, 503, 'Analytics storage is unavailable.', 'text/plain; charset=utf-8');
  }
}

module.exports = {dashboardPath, record, serve};
