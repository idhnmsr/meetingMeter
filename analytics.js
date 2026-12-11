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
const excludedInMemory = new Set();
const excludedKey = 'burnrate:analytics:v1:excluded';
const recordScript = `
if ARGV[2] ~= '' and redis.call('SISMEMBER', KEYS[3], ARGV[2]) == 1 then
  return 0
end
redis.call('HINCRBY', KEYS[1], ARGV[1], 1)
redis.call('EXPIRE', KEYS[1], ARGV[3])
if ARGV[1] == 'views' and ARGV[2] ~= '' then
  redis.call('SADD', KEYS[2], ARGV[2])
  redis.call('EXPIRE', KEYS[2], ARGV[3])
end
return 1
`;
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
  const visitor = ipDigest(req);
  if (!remoteConfigured) {
    if (excludedInMemory.has(visitor)) return;
    pruneMemory();
    if (!memory.has(day)) memory.set(day, {counts:{}, visitors:new Set()});
    const entry = memory.get(day);
    entry.counts[event] = (entry.counts[event] ?? 0) + 1;
    if (event === 'views' && visitor) entry.visitors.add(visitor);
    return;
  }
  const command = ['EVAL', recordScript, 3, ...keys(day), excludedKey, event, visitor ?? '', ttl];
  void pipeline([command]).catch(() => {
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
  const results = remoteConfigured ? await pipeline([...commands, ['SMEMBERS', excludedKey]]) : null;
  const excluded = results ? new Set(results.at(-1)) : excludedInMemory;
  for (const [index, day] of days.entries()) {
    const entry = memory.get(day);
    const counts = results
      ? results[index * 2]
      : counters.map(event => entry?.counts[event]);
    const visitors = results ? results[index * 2 + 1] : entry?.visitors ?? [];
    const [views, created, started, completed] = counts.map(value => Number(value ?? 0));
    let unique = 0;
    for (const visitor of visitors) {
      if (excluded.has(visitor)) continue;
      unique++;
      if (seen.has(visitor)) returning.add(visitor);
      seen.add(visitor);
    }
    daily.push({day, views, created, started, completed, unique});
  }
  const totals = Object.fromEntries(counters.map(event => [event, daily.reduce((sum, row) => sum + row[event], 0)]));
  return {daily, totals, unique:seen.size, returning:returning.size, excluded};
}

function dashboard({daily, totals, unique, returning, excluded}, visitor) {
  const exclusion = !visitor
    ? '<p>BurnRate could not detect your current IP.</p>'
    : excluded.has(visitor)
      ? '<p role="status"><strong>This IP is excluded.</strong> Future visits and room activity from this IP won’t count.</p>'
      : '<form method="post"><button class="outline" type="submit">Exclude this IP</button></form>';
  const metrics = [
    ['Page visits', totals.views], ['Approx. visitors', unique], ['Returned on another day', returning],
    ['Rooms created', totals.created], ['Meetings started', totals.started], ['Meetings completed', totals.completed]
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>BurnRate Analytics</title><link rel="stylesheet" href="/style.css"></head>
<body><header class="top"><div class="shell bar"><span class="brand">BurnRate</span></div></header>
<main class="shell analytics"><h1>Analytics</h1><p>Last 30 days · UTC</p>
${remoteConfigured ? '' : '<p class="analytics-notice">Temporary counters and IP exclusions reset when the server restarts. Connect persistent storage to retain them.</p>'}
<section class="analytics-exclude card" aria-labelledby="exclude-title">
<h2 id="exclude-title">Exclude your own activity</h2>
${exclusion}
<p>Exclusion applies to everyone sharing this IP. Earlier visits and room activity stay in the totals. Approximate visitor and repeat visitor counts remove this IP from previous days, too.</p>
</section>
<dl class="analytics-grid">${metrics.map(([label, value]) => `<div class="card"><dt>${label}</dt><dd>${value.toLocaleString('en')}</dd></div>`).join('')}</dl>
<p>Visits count page loads. Repeat visitors are IP hashes seen on more than one day. Shared networks and changing IP addresses make these estimates approximate. Room counts include all rooms created. Starts and completions exclude sample meetings.</p>
<div class="analytics-table"><table><caption>Daily activity</caption>
<thead><tr><th scope="col">Date</th><th scope="col">Visits</th><th scope="col">Approx. visitors</th><th scope="col">Rooms</th><th scope="col">Started</th><th scope="col">Completed</th></tr></thead>
<tbody>${daily.map(row => `<tr><th scope="row">${row.day}</th><td>${row.views}</td><td>${row.unique}</td><td>${row.created}</td><td>${row.started}</td><td>${row.completed}</td></tr>`).join('')}</tbody></table></div>
</main></body></html>`;
}

async function serve(req, res, send) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (!expectedCredential) return send(res, 404, 'Not found.', 'text/plain; charset=utf-8');
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) return send(res, 405, 'Method unavailable.', 'text/plain; charset=utf-8');
  if (!authorized(req)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="BurnRate Analytics", charset="UTF-8"');
    return send(res, 401, 'Authentication required.', 'text/plain; charset=utf-8');
  }
  try {
    const visitor = ipDigest(req);
    if (req.method === 'POST') {
      const protocol = req.socket.encrypted || (process.env.RENDER === 'true' && req.headers['x-forwarded-proto'] === 'https') ? 'https' : 'http';
      const origin = req.headers.origin;
      const ownOrigin = req.headers.host && origin === protocol + '://' + req.headers.host;
      // A same-origin form can send Origin: null because the page uses no-referrer.
      const sameOriginForm = (!origin || origin === 'null') && req.headers['sec-fetch-site'] === 'same-origin';
      if (!ownOrigin && !sameOriginForm) {
        return send(res, 403, 'Submit the form from the analytics page.', 'text/plain; charset=utf-8');
      }
      if (!visitor) return send(res, 400, 'BurnRate could not detect your current IP.', 'text/plain; charset=utf-8');
      if (remoteConfigured) await pipeline([['SADD', excludedKey, visitor]]);
      else excludedInMemory.add(visitor);
      res.setHeader('Location', dashboardPath);
      return send(res, 303, '', 'text/plain; charset=utf-8');
    }
    return send(res, 200, dashboard(await report(), visitor), 'text/html; charset=utf-8');
  } catch {
    return send(res, 503, 'Analytics storage is unavailable.', 'text/plain; charset=utf-8');
  }
}

module.exports = {dashboardPath, record, serve};
