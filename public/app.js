const $ = id => document.getElementById(id);
const currencies = ['USD','EUR','GBP','CAD','AUD','INR','JPY','SGD','IDR','VND'];
const roomId = /^\/join\/([\w-]+)$/.exec(location.pathname)?.[1];
let current, snapshot, stamped, inviteLink, busy, installEvent, revision = 0;
const isPreview = location.hostname.endsWith(".preview.chatgpt.site");

async function api(path, {method = 'GET', data, key} = {}) {
  const response = await fetch('/api/rooms' + path, {method, headers: {
    ...(data && {'Content-Type':'application/json'}), ...(key && {Authorization:'Bearer ' + key})
  }, body: data && JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), {status:response.status});
  return result;
}

function drawClock() {
  if (!snapshot) return;
  const extra = snapshot.status === 'running' ? (performance.now() - stamped) / 1000 : 0;
  const seconds = Math.floor(snapshot.elapsed + extra);
  $('elapsed').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2,'0')).join(':');
}

function money(amount, currency) {
  return new Intl.NumberFormat(undefined,{style:'currency',currency,currencyDisplay:'code'}).format(amount);
}

function show(state) {
  snapshot = state;
  stamped = performance.now();
  $('cost').textContent = state.cost === null ? '—' : money(state.cost, state.currency);
  $('cost-label-text').textContent = state.status === 'finished' ? 'FINAL ESTIMATED COST' : 'ESTIMATED MEETING COST';
  $('copy-result').hidden = state.status !== 'finished' || state.cost === null;
  const {status, guests, currency, minimumGuests} = state;
  $('status').textContent = {ready:'Ready',running:'Running',paused:'Paused',finished:'Ended'}[status];
  $('status').dataset.state = status;
  $('count').textContent = guests + (guests === 1 ? ' salary entry' : ' salary entries');
  $('currency').value = currency;
  $('currency').disabled = busy || status !== 'ready' || guests > 0;
  $('sample').hidden = guests > 0 || status !== 'ready';
  $('sample').disabled = busy;
  $('start').textContent = {ready:'▶ Start timer',running:'Ⅱ Pause timer',paused:'▶ Resume timer',finished:'Meeting ended'}[status];
  $('start').disabled = busy || status === 'finished';
  $('finish').disabled = busy || status === 'finished';
  $('room-id').value = state.id;
  const inviteClosed = status !== 'ready' || state.sample;
  $('room-id-row').hidden = isPreview || inviteClosed;
  $('copy').disabled = !inviteLink || inviteClosed;
  $('open-invite').hidden = !inviteLink || inviteClosed;
  if (inviteLink && !inviteClosed) $('open-invite').href = inviteLink;
  else $('open-invite').removeAttribute('href');
  $('qr').hidden = inviteClosed;
  const inviteHint = isPreview ? 'Run the downloaded app on the same Wi-Fi as participants to generate a QR code they can scan.' : 'Everyone, including the host, uses the QR code or invite link.';
  $('invite-note').textContent = state.sample ? 'This sample room uses mock salaries.' : inviteClosed ? 'Salary entry is closed.' : inviteHint;
  $('privacy-note').textContent = status === 'finished' && state.cost === null
    ? 'No meeting cost was available to share.'
    : status === 'ready'
    ? `Participant totals are shown after the timer starts, with at least ${minimumGuests} participant entries.`
    : status !== 'finished' && state.cost === null
      ? `Cost is hidden because the room has fewer than ${minimumGuests} participant entries.`
      : '';
  $('install').hidden = !state.downloadable && !installEvent;
  $('timer-hint').textContent = {ready:'Start when the meeting begins.',running:'The meeting cost is updating live.',paused:'The meeting timer is paused.',finished:'Room data has been cleared.'}[status];
  drawClock();
}

function clearRoom(downloadable = snapshot?.downloadable, summary, elapsed = 0) {
  if (current) {
    const saved = JSON.parse(localStorage.getItem('meeting.host') || 'null');
    if (saved?.id === current.id) localStorage.removeItem('meeting.host');
  }
  current = null;
  inviteLink = '';
  $('qr').removeAttribute('src');
  $('host-error').textContent = '';
  $('copy-result').textContent = 'Copy final cost';
  show({id:'', currency:summary?.currency ?? 'USD', downloadable, guests:0,
    status:'finished', elapsed, cost:summary?.cost ?? null});
}

async function command(action, data = {}) {
  if (!current || busy) return false;
  busy = true;
  revision++;
  show(snapshot);
  $('host-error').textContent = '';
  try {
    const state = await api('/' + current.id + '/' + action, {method:'POST', data, key:current.key});
    if (action === 'finish') clearRoom(state.downloadable, state.summary, state.elapsed);
    else show(state);
    return true;
  } catch (error) {
    if (error.status === 404) clearRoom();
    else $('host-error').textContent = error.message;
    return false;
  } finally {
    busy = false;
    revision++;
    show(snapshot);
  }
}

async function openMeeting(create = false) {
  if (busy) return;
  busy = true;
  revision++;
  $('new').disabled = true;
  $('host-error').textContent = '';
  try {
    let state;
    const saved = !create && JSON.parse(localStorage.getItem('meeting.host') || 'null');
    if (saved) {
      try {
        state = await api('/' + saved.id,{key:saved.key});
        current = saved;
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    if (!state) {
      if (!create) {
        localStorage.removeItem('meeting.host');
        location.replace('/');
        return;
      }
      state = await api('', {method:'POST'});
      const {id, key} = state;
      current = {id,key};
      localStorage.setItem('meeting.host',JSON.stringify(current));
    }
    inviteLink = '';
    $('qr').removeAttribute('src');
    show(state);
    if (isPreview || state.sample || state.status !== 'ready') return;
    const qr = await api('/' + current.id + '/qr',{key:current.key});
    inviteLink = qr.link;
    $('qr').src = qr.image;
  } catch (error) {
    $('host-error').textContent = error.message;
  } finally {
    busy = false;
    revision++;
    $('new').disabled = false;
    if (snapshot) show(snapshot);
  }
}

async function waitForResult(submission) {
  while (true) {
    try {
      const result = await api('/' + roomId + '/result', {method:'POST',data:{submission}});
      if (result.pending) continue;
      $('guest-ok').textContent = 'The meeting has ended.';
      $('guest-result').hidden = false;
      $('guest-result-value').textContent = result.summary.cost === null
        ? 'No cost available' : money(result.summary.cost, result.summary.currency);
      return;
    } catch (error) {
      if (error.status === 404 || error.status === 403) {
        $('guest-ok').textContent = 'The room is closed. Ask the host for the final cost.';
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }
}

async function guestPage() {
  $('guest').hidden = false;
  const path = '/' + roomId + '/join';
  try {
    const state = await api(path);
    if (state.sample) throw new Error('This sample room only uses mock salaries.');
    if (state.status !== 'ready') throw new Error('Salary entries closed when the timer started.');
    const salaryCurrency = $('guest-currency');
    salaryCurrency.append(...currencies.map(code => new Option(code,code)));
    salaryCurrency.value = state.currency;
    $('guest-display-currency').textContent = state.currency;
    // This random receipt is held only in this page and prevents double-counting retries.
    const submission = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    $('submit-salary').disabled = false;
    $('guest-form').onsubmit = async event => {
      event.preventDefault();
      $('guest-error').textContent = '';
      $('submit-salary').disabled = true;
      try {
        await api(path,{method:'POST',data:{submission,salaryCurrency:salaryCurrency.value,monthlySalary:$('guest-salary').valueAsNumber}});
        $('guest-salary').value = '';
        $('guest-form').hidden = true;
        $('guest-ok').textContent = 'Your salary was included anonymously. Keep this page open to see the final cost.';
        void waitForResult(submission);
      } catch (error) {
        $('guest-error').textContent = error.message;
        if (error.status === 404) {
          $('guest-salary').value = '';
          $('guest-form').hidden = true;
        }
      } finally {
        $('submit-salary').disabled = false;
      }
    };
  } catch (error) {
    $('guest-error').textContent = error.message;
    $('guest-form').hidden = true;
  }
}

function homePage() {
  $('home').hidden = false;
  $('join-room').onclick = () => {
    $('join-error').textContent = '';
    $('join-dialog').showModal();
  };
  $('join-cancel').onclick = () => $('join-dialog').close();
  $('join-by-id').onsubmit = event => {
    event.preventDefault();
    const id = $('join-id').value.trim();
    if (!/^[A-Za-z0-9_-]{24}$/.test(id)) {
      $('join-error').textContent = 'Enter the 24-character room ID from your host.';
      return;
    }
    location.assign('/join/' + id);
  };
  $('create-room').onclick = async () => {
    const button = $('create-room');
    button.disabled = true;
    $('home-error').textContent = '';
    try {
      const saved = JSON.parse(localStorage.getItem('meeting.host') || 'null');
      if (saved) {
        try {
          await api('/' + saved.id, {key:saved.key});
          if (!confirm('Delete your existing room and create a new one?')) return;
          await api('/' + saved.id + '/finish', {method:'POST',data:{},key:saved.key});
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        localStorage.removeItem('meeting.host');
      }
      const {id, key} = await api('', {method:'POST'});
      localStorage.setItem('meeting.host',JSON.stringify({id,key}));
      location.assign('/room');
    } catch (error) {
      $('home-error').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

function hostPage() {
  if (isPreview) {
    $('qr-frame').hidden = true;
    $('copy').hidden = true;
    $('preview-download').hidden = false;
    $('invite-note').textContent = 'Run the downloaded app on the same Wi-Fi as participants to generate a QR code they can scan.';
  }
  $('host').hidden = false;
  $('room-actions').hidden = false;
  $('room-id').onclick = event => event.target.select();
  $('currency').append(...currencies.map(code => new Option(code,code)));
  $('new').onclick = async () => {
    if (current) {
      if ((snapshot.status !== 'ready' || snapshot.guests) &&
          !confirm('Delete this room and its data, then create a new room?')) return;
      if (!await command('finish') && current) return;
    }
    await openMeeting(true);
  };
  $('sample').onclick = () => command('sample');
  $('start').onclick = () => {
    if (snapshot.status === 'ready' && snapshot.guests < snapshot.minimumGuests &&
         !confirm(`Starting closes salary entry. With fewer than ${snapshot.minimumGuests} participant entries, no cost will be shown. Start the timer?`)) return;
    command(snapshot.status === 'running' ? 'pause' : 'start');
  };
  $('finish').onclick = () => { if (confirm('Close this room and delete the meeting data?')) command('finish'); };
  $('currency').onchange = event => command('currency',{currency:event.target.value});
  $('copy-result').onclick = async () => {
    const text = 'Final estimated meeting cost: ' + money(snapshot.cost, snapshot.currency);
    try {
      await navigator.clipboard.writeText(text);
      $('copy-result').textContent = 'Copied';
    } catch {
      prompt('Copy the final meeting cost', text);
    }
  };
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      $('copy').textContent = 'Copied!';
      setTimeout(() => { $('copy').textContent = 'Copy invite link ↗'; },1500);
    } catch {
      prompt('Copy this invite link',inviteLink);
    }
  };
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installEvent = event;
    $('install').hidden = false;
    $('install').textContent = 'Install host app ↓';
  });
  $('install').onclick = event => {
    if (!installEvent) return;
    event.preventDefault();
    installEvent.prompt();
    installEvent = null;
    $('install').textContent = 'Download host app ↓';
    $('install').hidden = !snapshot?.downloadable;
  };
  openMeeting();
  setInterval(drawClock,100);
  setInterval(async () => {
    if (!current || busy) return;
    const before = ++revision;
    try {
      const state = await api('/' + current.id,{key:current.key});
      if (before === revision) show(state);
    } catch (error) {
      if (before !== revision) return;
      if (error.status === 404) clearRoom();
      else $('host-error').textContent = error.message;
    }
  },1000);
}

if (roomId) guestPage();
else if (location.pathname === '/room') hostPage();
else homePage();
