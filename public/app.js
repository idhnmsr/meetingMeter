const $ = id => document.getElementById(id);
const sampleMonthlySalaries = [2300, 3200, 4100, 5200, 6400, 7800, 9200, 10800, 12600, 15000];
const currencies = ['USD','EUR','GBP','CAD','AUD','INR','JPY','SGD'];
const roomId = /^\/join\/([\w-]+)$/.exec(location.pathname)?.[1];
let current, snapshot, stamped, inviteLink, hostSalary, busy, installEvent, revision = 0;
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
  const money = value => new Intl.NumberFormat(undefined,{style:'currency',currency:snapshot.currency}).format(value);
  $('cost').textContent = money(snapshot.cost + extra * snapshot.hourly / 3600);
  $('minute').textContent = money(snapshot.hourly / 60);
  $('hourly').textContent = money(snapshot.hourly);
}

function show(state) {
  snapshot = state;
  stamped = performance.now();
  const {status, guests, hostIncluded, currency} = state;
  $('status').textContent = {ready:'Ready',running:'Running',paused:'Paused',finished:'Ended'}[status];
  $('status').dataset.state = status;
  const total = guests + Number(hostIncluded);
  $('count').textContent = total + (total === 1 ? ' salary entry' : ' salary entries') + (hostIncluded ? ' · Host included' : '');
  $('currency').value = currency;
  $('currency').disabled = busy || status !== 'ready' || total > 0;
  $('host-unit').textContent = '(' + currency + ')';
  $('host-edit').textContent = hostIncluded ? 'Edit host salary' : '＋ Add host salary';
  $('sample').hidden = total > 0 || status !== 'ready';
  $('sample').disabled = busy;
  $('host-edit').disabled = busy || status === 'finished';
  $('remove').hidden = !hostIncluded;
  $('start').textContent = {ready:'▶ Start timer',running:'Ⅱ Pause timer',paused:'▶ Resume timer',finished:'Meeting ended'}[status];
  $('start').disabled = busy || status === 'finished';
  $('finish').disabled = busy || status === 'finished';
  $('room-id').value = state.id;
  $('room-id-row').hidden = isPreview || status === 'finished';
  $('copy').disabled = !inviteLink || status === 'finished';
  $('qr').hidden = status === 'finished';
  const inviteHint = isPreview ? 'Run the downloaded app on the same Wi-Fi as participants to generate a QR code they can scan.' : 'Participants can join from their phone.';
  $('invite-note').textContent = status === 'finished' ? 'This meeting is closed to new entries.' : inviteHint;
  $('install').hidden = !state.downloadable && !installEvent;
  $('timer-hint').textContent = {ready:'Start when the meeting begins.',running:'The meeting cost is updating live.',paused:'The meeting timer is paused.',finished:'The final cost is shown above.'}[status];
  drawClock();
}

async function command(action, data = {}, errorId = 'host-error') {
  if (!current || busy) return false;
  busy = true;
  revision++;
  show(snapshot);
  $(errorId).textContent = '';
  try {
    const state = await api('/' + current.id + '/' + action, {method:'POST', data, key:current.key});
    show(state);
    return true;
  } catch (error) {
    $(errorId).textContent = error.message;
    return false;
  } finally {
    busy = false;
    revision++;
    show(snapshot);
  }
}

async function openMeeting(create = false, sample = false) {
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
      state = await api('', {method:'POST'});
      const {id, key} = state;
      if (sample) {
        const currency = snapshot.currency;
        if (currency !== state.currency) {
          await api('/' + id + '/currency', {method:'POST',data:{currency},key});
        }
        await Promise.all(sampleMonthlySalaries.map(monthlySalary => api('/' + id + '/join', {
          method:'POST',data:{currency,monthlySalary}
        })));
        state = await api('/' + id,{key});
      }
      current = {id,key};
      localStorage.setItem('meeting.host',JSON.stringify(current));
    }
    hostSalary = '';
    inviteLink = '';
    $('qr').removeAttribute('src');
    show(state);
    if (isPreview) return;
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

async function guestPage() {
  $('guest').hidden = false;
  const path = '/' + roomId + '/join';
  try {
    const state = await api(path);
    if (state.status === 'finished') throw new Error('This meeting has ended.');
    $('guest-unit').textContent = '(' + state.currency + ')';
    const guestKey = 'meeting.guest.' + roomId;
    let guest = localStorage.getItem(guestKey);
    $('submit-salary').disabled = false;
    if (guest) $('submit-salary').textContent = 'Update my salary';
    $('guest-form').onsubmit = async event => {
      event.preventDefault();
      $('guest-error').textContent = '';
      $('guest-ok').textContent = '';
      $('submit-salary').disabled = true;
      try {
        const result = await api(path,{method:'POST',data:{guest,currency:state.currency,monthlySalary:$('guest-salary').valueAsNumber}});
        guest = result.guest;
        localStorage.setItem(guestKey,guest);
        $('guest-salary').value = '';
        $('guest-ok').textContent = 'Your salary is included in the meeting cost.';
        $('submit-salary').textContent = 'Update my salary';
      } catch (error) {
        $('guest-error').textContent = error.message;
      } finally {
        $('submit-salary').disabled = false;
      }
    };
  } catch (error) {
    $('guest-error').textContent = error.message;
    $('guest-form').hidden = true;
  }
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
  $('join-room').onclick = () => {
    $('join-error').textContent = '';
    $('join-dialog').showModal();
  };
  $('join-cancel').onclick = () => $('join-dialog').close();
  $('room-id').onclick = event => event.target.select();
  $('join-by-id').onsubmit = event => {
    event.preventDefault();
    const id = $('join-id').value.trim();
    if (!/^[A-Za-z0-9_-]{24}$/.test(id)) {
      $('join-error').textContent = 'Enter the 24-character room ID from your host.';
      return;
    }
    location.assign('/join/' + id);
  };
  $('currency').append(...currencies.map(code => new Option(code,code)));
  $('new').onclick = async () => {
    if (snapshot && ['running','paused'].includes(snapshot.status)) {
      if (!confirm('End this meeting and create a new one?')) return;
      if (!await command('finish')) return;
    }
    await openMeeting(true);
  };
  $('sample').onclick = () => openMeeting(true, true);
  $('start').onclick = () => command(snapshot.status === 'running' ? 'pause' : 'start');
  $('finish').onclick = () => { if (confirm('End this meeting and close the invite?')) command('finish'); };
  $('currency').onchange = event => command('currency',{currency:event.target.value});
  $('host-edit').onclick = () => {
    if (!snapshot) return;
    $('host-salary').value = hostSalary;
    $('salary-error').textContent = '';
    $('salary-dialog').showModal();
  };
  $('cancel').onclick = () => $('salary-dialog').close();
  $('host-form').onsubmit = async event => {
    event.preventDefault();
    const monthlySalary = $('host-salary').valueAsNumber;
    if (await command('salary',{monthlySalary},'salary-error')) {
      hostSalary = monthlySalary;
      $('salary-dialog').close();
    }
  };
  $('remove').onclick = async () => {
    if (await command('salary',{monthlySalary:0},'salary-error')) {
      hostSalary = '';
      $('salary-dialog').close();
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
      if (before === revision) $('host-error').textContent = error.message;
    }
  },1500);
}

if (roomId) guestPage();
else hostPage();
