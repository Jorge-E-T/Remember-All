/* =========================================================
   Google Calendar for Remember-All
   • Reminders with a date go to a calendar called
     "Remember-All" in your Google account, with Google's
     own notifications (phone / computer).
   • Permission asked: calendar.app.created — the app can only
     see and change the calendar it created, nothing else.
   • Each reminder has a fixed event id ("ra" + its id), so
     any device can update the same event without duplicates.
   • Google's sign-in lasts about an hour; after that the 📅
     button in the top bar asks for one tap to update again.
   ========================================================= */
(function (global) {
  'use strict';
  const RA = () => global.RA;
  const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
  // read-only: lets Remember-All SEE your other Google calendars (it can never change them)
  const READ = ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly'];
  let readOk = (() => { try { return sessionStorage.getItem('ra.gread') === '1'; } catch (_) { return false; } })();
  const API = 'https://www.googleapis.com/calendar/v3';
  const mockUrl = (() => { try { return localStorage.getItem('ra.mockGcal') || ''; } catch (_) { return ''; } })();
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  let token = '', exp = 0, busy = false, again = false, status = 'idle', errMsg = '', lastPush = 0, pendingN = 0;
  try { const t = JSON.parse(sessionStorage.getItem('ra.gtok') || 'null'); if (t && t.exp > Date.now()) { token = t.t; exp = t.exp; } } catch (_) { /* ignore */ }

  const cfg = () => (RA() && RA().D.cfg) || {};
  const clientId = () => String(cfg().gClientId || '').trim();
  const isOn = () => !!cfg().gcalOn && !!clientId();
  const sentKey = 'ra.gcalSent';
  const loadSent = () => { try { return JSON.parse(localStorage.getItem(sentKey) || '{}') || {}; } catch (_) { return {}; } };
  const saveSent = (s) => { try { localStorage.setItem(sentKey, JSON.stringify(s)); } catch (_) { /* ignore */ } };

  /* ---------- Google sign-in (Google Identity Services) ---------- */
  function loadGis() {
    if (global.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = () => res(); s.onerror = () => rej(new Error('Could not reach Google. Check the internet connection.')); document.head.appendChild(s); });
  }
  const tokenOk = () => token && Date.now() < exp - 60000;
  async function getToken(interactive) {
    if (tokenOk()) return token;
    if (!interactive) return '';
    if (mockUrl) { token = 'mock'; exp = Date.now() + 3600000; readOk = true; return token; }
    await loadGis();
    return new Promise((res, rej) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: clientId(), scope: [SCOPE, ...READ].join(' '),
        callback: (r) => {
          if (r.error) { rej(new Error(r.error_description || r.error)); return; }
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) { rej(new Error('Calendar permission wasn’t given. Tick the calendar boxes on Google’s screen.')); return; }
          readOk = google.accounts.oauth2.hasGrantedAllScopes(r, ...READ); try { sessionStorage.setItem('ra.gread', readOk ? '1' : '0'); } catch (_) { /* ignore */ }
          token = r.access_token; exp = Date.now() + (+r.expires_in || 3600) * 1000;
          try { sessionStorage.setItem('ra.gtok', JSON.stringify({ t: token, exp })); } catch (_) { /* ignore */ }
          res(token);
        },
        error_callback: (e) => rej(new Error(e && e.type === 'popup_closed' ? 'The Google window was closed before finishing.' : e && e.type === 'popup_failed_to_open' ? 'The Google window was blocked. Allow pop-ups for this site and try again.' : (e && (e.message || e.type)) || 'Google sign-in failed.'))
      });
      tc.requestAccessToken({ prompt: cfg().gcalGranted ? '' : 'consent' });
    });
  }
  async function api(method, path, body) {
    if (mockUrl) {
      const r = await fetch(mockUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'gcal', method, path, body }) });
      const j = await r.json(); if (j.status >= 400) return { _status: j.status }; return j.data || {};
    }
    const r = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { token = ''; exp = 0; const e = new Error('Google sign-in expired.'); e.code = 401; throw e; }
    if (r.status === 404 || r.status === 410 || (r.status === 409 && method === 'POST')) return { _status: r.status };
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = (j.error && j.error.message) || ('Google Calendar error ' + r.status);
      const e = new Error(/has not been used|is disabled/i.test(m) ? 'The Google Calendar API isn’t turned on for this project yet (setup step 1).' : m); e.code = r.status; throw e;
    }
    return j;
  }
  async function ensureCalendar() {
    const id = cfg().gcalId;
    if (id) {
      let r; try { r = await api('GET', `/calendars/${encodeURIComponent(id)}`); } catch (e) { if (e.code === 403) r = { _status: 403 }; else throw e; }
      if (!r._status) return id; // still there and still ours
    }
    const c = await api('POST', '/calendars', { summary: 'Remember-All', description: 'Reminders from the Remember-All app. Changes made here are replaced by the app — edit reminders in Remember-All.', timeZone: TZ });
    RA().setCfg({ gcalId: c.id });
    saveSent({}); // a new calendar: send everything again
    return c.id;
  }

  /* ---------- reminder → event ---------- */
  const evIdOf = (r) => (r && r.gEvent ? r.gEvent : evId(r.id));
  const evId = (id) => { const x = String(id).toLowerCase().replace(/[^a-v0-9]/g, ''); return ('ra' + x + '00000').slice(0, Math.max(7, x.length + 2)); };
  const RR = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' };
  function eventFor(r) {
    if (!r.due) return null;
    const rep = r.repeat && r.repeat !== 'none';
    if (r.done && !rep) return null;
    if (r.gFrom) return null;
    const c = cfg(), end = RA().endOf(r), sc = r.scope === 'personal' ? '🏠' : '💼';
    const steps = (r.steps || []).map((x) => `${x.done ? '☑' : '☐'} ${x.t}`).join('\n');
    const ev = {
      summary: r.special === 'birthday' ? `🎂 ${r.title}’s birthday` : r.special === 'anniversary' ? `💍 ${r.title} anniversary` : `${sc} ${r.star ? '⭐ ' : ''}${r.title}`,
      description: [r.notes, r.bill ? `Bill: ${r.bill.amount ? RA().money(r.bill.amount) : ''}${r.bill.party ? ' to ' + r.bill.party : ''}` : '', steps, r.cat ? 'Category: ' + r.cat : '', r.born ? (r.special === 'birthday' ? 'Born ' : 'Since ') + r.born : '', `${r.scope === 'personal' ? 'Personal' : 'Business'} reminder from Remember-All.`].filter(Boolean).join('\n\n'),
      colorId: r.scope === 'personal' ? '11' : '9',
      status: 'confirmed', transparency: 'transparent'
    };
    if (r.time && end === r.due) {
      const st = `${r.due}T${r.time}:00`, d = new Date(st); d.setMinutes(d.getMinutes() + 30);
      const p = (n) => String(n).padStart(2, '0');
      ev.start = { dateTime: st, timeZone: TZ };
      ev.end = { dateTime: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`, timeZone: TZ };
      const m = c.nTimed == null ? 30 : +c.nTimed;
      ev.reminders = { useDefault: false, overrides: m < 0 ? [] : [{ method: 'popup', minutes: m }] };
      if (+r.lead > 0) ev.reminders.overrides.push({ method: 'popup', minutes: Math.min(40320, +r.lead * 1440) });
    } else {
      ev.start = { date: r.due };
      ev.end = { date: RA().addDays(end, 1) };
      const m = c.nAllDay == null ? 900 : +c.nAllDay;
      ev.reminders = { useDefault: false, overrides: m < 0 ? [] : [{ method: 'popup', minutes: m }] };
      if (+r.lead > 1) ev.reminders.overrides.push({ method: 'popup', minutes: Math.min(40320, +r.lead * 1440 - 540) }); // N days before, 9 AM
      if (r.time) ev.summary += ` · ${r.time}`;
    }
    if (rep) ev.recurrence = [`RRULE:FREQ=${RR[r.repeat]}`];
    return ev;
  }
  function plan() {
    const sent = loadSent(), out = [];
    const seen = new Set();
    for (const r of RA().D.todos) {
      seen.add(r.id);
      const ev = eventFor(r), h = ev ? JSON.stringify(ev) : '';
      if ((sent[r.id] || '') !== h) out.push({ id: r.id, ev, h });
    }
    for (const id of Object.keys(sent)) if (!seen.has(id) && sent[id]) out.push({ id, ev: null, h: '' });
    return out;
  }

  /* ---------- sending ---------- */
  async function push(interactive = false) {
    if (!isOn() || !RA() || !RA().key()) { pendingN = 0; paint(); return; }
    if (busy) { again = true; return; }
    const work = plan(); pendingN = work.length;
    if (!work.length && !interactive && !(tokenOk() && pullDue())) { if (status !== 'error') status = 'ok'; paint(); return; }
    busy = true; again = false; errMsg = '';
    try {
      if (!(await getToken(interactive))) { status = 'needtap'; return; }
      if (interactive && !cfg().gcalGranted) RA().setCfg({ gcalGranted: true });
      status = 'busy'; paint();
      const cal = encodeURIComponent(await ensureCalendar());
      const sent = loadSent();
      const upd = loadUpd();
      for (const w of plan()) {
        const rec = RA().D.todos.find((x) => x.id === w.id), eid = rec ? evIdOf(rec) : (loadIds()[w.id] || evId(w.id));
        if (w.ev) {
          let r = await api('PUT', `/calendars/${cal}/events/${eid}`, w.ev);
          if (r._status === 404) r = await api('POST', `/calendars/${cal}/events`, { ...w.ev, id: eid });
          if (r && r.updated) upd[eid] = r.updated;
          const ids = loadIds(); ids[w.id] = eid; saveIds(ids);
          sent[w.id] = w.h; saveUpd(upd);
        } else {
          await api('DELETE', `/calendars/${cal}/events/${eid}`);
          delete sent[w.id];
        }
        saveSent(sent); pendingN = Math.max(0, pendingN - 1);
      }
      status = 'ok'; lastPush = Date.now(); pendingN = plan().length;
      await pull(decodeURIComponent(cal), interactive);
    } catch (e) {
      if (e.code === 401) status = 'needtap';
      else { status = 'error'; errMsg = e.message || String(e); }
    } finally { busy = false; paint(); }
    if (again) push(false);
  }
  /* ---------- reading FROM Google ---------- */
  const updKey = 'ra.gcalUpd', idsKey = 'ra.gcalIds', ownKey = 'ra.gOwnPull';
  const loadUpd = () => { try { return JSON.parse(localStorage.getItem(updKey) || '{}') || {}; } catch (_) { return {}; } };
  const saveUpd = (o) => { try { localStorage.setItem(updKey, JSON.stringify(o)); } catch (_) { /* ignore */ } };
  const loadIds = () => { try { return JSON.parse(localStorage.getItem(idsKey) || '{}') || {}; } catch (_) { return {}; } };
  const saveIds = (o) => { try { localStorage.setItem(idsKey, JSON.stringify(o)); } catch (_) { /* ignore */ } };
  let lastPull = 0;
  const pullDue = () => Date.now() - lastPull > 5 * 60000;
  const p2 = (n) => String(n).padStart(2, '0');
  const localOf = (dt) => { const d = new Date(dt); return [`${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`, `${p2(d.getHours())}:${p2(d.getMinutes())}`]; };
  const plain = (h) => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').trim();
  function when(e) {
    const allDay = !!(e.start && e.start.date);
    if (allDay) { const st = e.start.date, en = e.end && e.end.date ? RA().addDays(e.end.date, -1) : st; return { start: st, end: en < st ? st : en, time: '', endTime: '' }; }
    const [sd, st] = localOf(e.start.dateTime), [ed2, et] = localOf((e.end && e.end.dateTime) || e.start.dateTime);
    let end = ed2; if (et === '00:00' && end > sd) end = RA().addDays(end, -1);
    return { start: sd, end: end < sd ? sd : end, time: st, endTime: et };
  }
  async function listAll(path) {
    const out = []; let tok = '';
    for (let i = 0; i < 10; i++) { const r = await api('GET', path + (tok ? `&pageToken=${encodeURIComponent(tok)}` : '')); if (r._status) break; (r.items || []).forEach((x) => out.push(x)); tok = r.nextPageToken; if (!tok) break; }
    return out;
  }
  async function pull(ownCal, force) {
    if (!force && !pullDue()) return;
    lastPull = Date.now();
    try {
      if (readOk) await pullOthers(ownCal);
      else gErr = 'Google didn’t give permission to read your calendars. Tap “Update Google Calendar now” and tick all the boxes.';
    } catch (e) { gErr = e.message || String(e); }
    try { await pullOwn(ownCal); } catch (e) { gErr = gErr || (e.message || String(e)); }
    paint();
  }
  let gErr = '';
  async function pullOthers(ownCal) {
    gErr = '';
    const list = await listAll('/users/me/calendarList?minAccessRole=reader&maxResults=250');
    const cals = {};
    list.forEach((c) => { if (c.id === ownCal || c.deleted) return; cals[c.id] = { name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor || '#4285f4', primary: !!c.primary }; });
    let show = cfg().gShow;
    if (!Array.isArray(show)) { show = Object.keys(cals).filter((k) => cals[k].primary); RA().setCfg({ gShow: show }); }
    const from = RA().addDays(RA().today(), -31), to = RA().addDays(RA().today(), 400), events = [];
    for (const id of show.filter((k) => cals[k])) {
      const items = await listAll(`/calendars/${encodeURIComponent(id)}/events?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${encodeURIComponent(from + 'T00:00:00Z')}&timeMax=${encodeURIComponent(to + 'T23:59:59Z')}`);
      items.forEach((e) => {
        if (e.status === 'cancelled' || !e.start) return;
        const w = when(e);
        events.push({ id: e.id, cal: id, title: e.summary || '(no title)', ...w, loc: e.location || '', desc: plain(e.description).slice(0, 400), link: e.htmlLink || '' });
      });
    }
    RA().setGcache({ fetchedAt: Date.now(), cals, events });
  }
  // two-way: what you change in Google's “Remember-All” calendar comes back into the app
  const FREQ = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
  const titleOf = (s) => String(s || '').replace(/^(💼|🏠)\s*/u, '').replace(/^⭐\s*/u, '').replace(/\s·\s\d{1,2}:\d{2}$/, '').trim();
  const notesOf = (d) => plain(d).split(/\n\s*\n/).filter((b) => !/^(Bill: |Category: |Born |Since |[☐☑] )|reminder from Remember-All\.$/.test(b.trim())).join('\n\n').trim();
  async function pullOwn(ownCal) {
    if (cfg().gTwoWay === false || !ownCal) return;
    const since = (() => { try { return localStorage.getItem(ownKey); } catch (_) { return null; } })(), startedAt = new Date(Date.now() - 60000).toISOString();
    try { localStorage.setItem(ownKey, startedAt); } catch (_) { /* ignore */ }
    if (!since) return; // first time: just remember "from now on"
    const items = await listAll(`/calendars/${encodeURIComponent(ownCal)}/events?showDeleted=true&maxResults=2500&updatedMin=${encodeURIComponent(since)}`);
    const upd = loadUpd(), sent = loadSent(), ids = loadIds(); let n = 0;
    for (const e of items) {
      if (e.recurringEventId) continue; // one changed day of a repeating reminder: ignored
      if (upd[e.id] && upd[e.id] === e.updated) continue; // our own change
      const r = RA().D.todos.find((x) => evIdOf(x) === e.id || ids[x.id] === e.id);
      if (e.status === 'cancelled') {
        if (r && !r.done && sent[r.id]) { RA().dropIds([r.id]); delete sent[r.id]; n++; }
        upd[e.id] = e.updated; continue;
      }
      const w = when(e), rep = ((e.recurrence || []).join(' ').match(/FREQ=(\w+)/) || [])[1];
      if (!r) { // a new event you added to the Remember-All calendar in Google
        const id = RA().uid();
        RA().upsert('todos', { id, gEvent: e.id, title: titleOf(e.summary) || '(no title)', notes: notesOf(e.description), due: w.start, end: w.end > w.start ? w.end : '', time: w.end > w.start ? '' : w.time,
          scope: e.colorId === '9' ? 'business' : 'personal', repeat: FREQ[rep] || 'none', done: false, createdAt: Date.now() });
        ids[id] = e.id; upd[e.id] = e.updated; n++; continue;
      }
      const c = JSON.parse(JSON.stringify(r)), before = JSON.stringify(c);
      if (!c.special) { c.title = titleOf(e.summary) || c.title; c.star = /⭐/u.test(e.summary || '') || false; }
      c.due = w.start; c.end = !c.special && w.end > w.start ? w.end : ''; c.time = w.end > w.start ? (c.time || '') : w.time;
      const nt = notesOf(e.description); if (nt !== (c.notes || '')) c.notes = nt;
      if (!c.special) c.repeat = FREQ[rep] || 'none';
      upd[e.id] = e.updated;
      if (JSON.stringify(c) !== before) { RA().upsert('todos', c); n++; }
    }
    saveUpd(upd); saveSent(sent); saveIds(ids);
    if (n) RA().toast(`📅 ${n} change${n === 1 ? '' : 's'} from Google Calendar`, 'ok');
  }
  setInterval(() => { if (isOn() && RA() && RA().key() && tokenOk()) push(false); }, 5 * 60000);

  let kickT = 0;
  const kick = () => { clearTimeout(kickT); kickT = setTimeout(() => { pendingN = isOn() && RA().key() ? plan().length : 0; paint(); if (tokenOk()) push(false); else if (pendingN) { status = 'needtap'; paint(); } }, 1200); };

  async function connect(id) {
    const changed = id.trim() !== clientId();
    RA().setCfg({ gClientId: id.trim(), gcalOn: true, ...(changed ? { gcalGranted: false } : {}) });
    if (changed) { token = ''; exp = 0; try { sessionStorage.removeItem('ra.gtok'); } catch (_) { /* ignore */ } }
    status = 'busy'; paint();
    await push(true);
    if (status === 'ok') RA().toast('Google Calendar connected 📅', 'ok');
  }
  function turnOff() {
    RA().setCfg({ gcalOn: false });
    try { if (token && !mockUrl && global.google) google.accounts.oauth2.revoke(token, () => {}); } catch (_) { /* ignore */ }
    token = ''; exp = 0; try { sessionStorage.removeItem('ra.gtok'); } catch (_) { /* ignore */ }
    status = 'idle'; pendingN = 0; paint();
  }

  /* ---------- UI ---------- */
  function pill() {
    const p = document.getElementById('gcalPill'); if (!p) return;
    const gc = RA() && RA().D.gcache, stale = isOn() && !tokenOk() && (cfg().gShow || []).length && (!gc || Date.now() - (gc.fetchedAt || 0) > 3 * 3600e3);
    const show = isOn() && RA() && RA().key() && (status === 'needtap' || status === 'error' || status === 'busy' || pendingN > 0 || stale);
    p.classList.toggle('hidden', !show);
    if (!show) return;
    p.className = 'sync-pill ' + (status === 'error' ? 'bad' : 'busy');
    p.innerHTML = `📅<span>${status === 'busy' ? 'Updating…' : status === 'error' ? 'Calendar problem' : `Update calendar${pendingN ? ` (${pendingN})` : ''}`}</span>`;
    p.title = status === 'error' ? errMsg : 'Tap to send your changes to Google Calendar';
  }
  function paint() { pill(); const c = document.getElementById('gcalCard'); if (c) renderCard(c); }
  const NT = [[-1, 'No notification'], [0, 'At the time'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [1440, '1 day before']];
  const NA = [[-1, 'No notification'], [360, 'Day before at 6 PM'], [900, 'Day before at 9 AM'], [2340, '2 days before at 9 AM'], [0, 'At midnight that day']];
  function renderCard(el) {
    const esc = RA().esc, c = cfg();
    const sel = (id, list, v) => `<select id="${id}">${list.map(([m, l]) => `<option value="${m}"${+v === m ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    if (!isOn()) {
      el.innerHTML = `<h3>📅 Google Calendar</h3>
        <p class="muted">Put your dated reminders in a <b>Remember-All</b> calendar in your Google account, so Google Calendar notifies you on your phone and PC. Remember-All can only see and change that one calendar.</p>
        <label class="field"><span>Google “Client ID” (from the setup steps)</span><input id="gcId" value="${esc(c.gClientId || '')}" placeholder="1234…apps.googleusercontent.com" autocomplete="off" spellcheck="false"></label>
        <p class="err" id="gcErr">${status === 'error' ? esc(errMsg) : ''}</p>
        <div class="set-row"><button class="btn btn-primary" type="button" id="gcOn">Connect Google Calendar</button></div>`;
      el.querySelector('#gcOn').onclick = async () => {
        const v = el.querySelector('#gcId').value.trim(), er = el.querySelector('#gcErr');
        if (!/\.apps\.googleusercontent\.com$/.test(v) && !mockUrl) { er.textContent = 'That doesn’t look like a Client ID — it ends with .apps.googleusercontent.com'; return; }
        try { await connect(v); } catch (e) { er.textContent = e.message; }
      };
      return;
    }
    const st = status === 'busy' ? 'Updating Google Calendar…' : status === 'error' ? `⚠️ ${esc(errMsg)}` : status === 'needtap' ? `🔑 Google needs a tap to continue${pendingN ? ` — ${pendingN} change${pendingN === 1 ? '' : 's'} waiting` : ''}.`
      : pendingN ? `${pendingN} change${pendingN === 1 ? '' : 's'} waiting.` : `✅ Up to date${lastPush ? ' · ' + new Date(lastPush).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`;
    el.innerHTML = `<h3>📅 Google Calendar</h3>
      <p class="${status === 'error' || status === 'needtap' ? 'err' : 'muted'}">${st}</p>
      <div class="form-grid"><label class="field"><span>Notify me (reminders with a time)</span>${sel('gcNT', NT, c.nTimed == null ? 30 : c.nTimed)}</label>
      <label class="field"><span>Notify me (all-day reminders)</span>${sel('gcNA', NA, c.nAllDay == null ? 900 : c.nAllDay)}</label></div>
      <h4>📥 Show events from your Google calendars</h4>
      ${(() => { const gc = RA().D.gcache, show = cfg().gShow || [];
        if (!gc || !gc.cals || !Object.keys(gc.cals).length) return '<p class="muted small">Tap <b>Update Google Calendar now</b> to load your calendars, then tick the ones to show.</p>';
        return `<div class="gcal-list">${Object.entries(gc.cals).sort((a, b) => (b[1].primary ? 1 : 0) - (a[1].primary ? 1 : 0) || a[1].name.localeCompare(b[1].name)).map(([id, c]) => `<label class="tog"><input type="checkbox" data-gshow="${esc(id)}" ${show.includes(id) ? 'checked' : ''}><i class="gdot" style="background:${esc(c.color)}"></i> ${esc(c.name)}${c.primary ? ' <span class="muted small">(main)</span>' : ''}</label>`).join('')}</div>
          <p class="muted small">${gc.events ? gc.events.length : 0} events read${gc.fetchedAt ? ' · ' + new Date(gc.fetchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}. Remember-All can only look at these calendars — it never changes them.</p>`; })()}
      <label class="tog"><input type="checkbox" id="gcTwo" ${cfg().gTwoWay === false ? '' : 'checked'}> ↔️ Changes I make in Google’s <b>Remember-All</b> calendar come back into the app</label>
      ${gErr ? `<p class="err small">${esc(gErr)}</p>` : ''}
      <div class="set-row" style="margin-top:10px"><button class="btn btn-primary" type="button" id="gcNow">Update Google Calendar now</button><button class="btn" type="button" id="gcOff">Turn off</button></div>
      <p class="muted small">Google’s sign-in lasts about an hour. After that, tap 📅 in the top bar (or the button above) to send new changes. On your phone, open the Google Calendar app and make sure the <b>Remember-All</b> calendar is ticked and its notifications are on.</p>`;
    el.querySelector('#gcNow').onclick = () => push(true);
    el.querySelectorAll('[data-gshow]').forEach((cb) => { cb.onchange = () => { const set = new Set(cfg().gShow || []); if (cb.checked) set.add(cb.dataset.gshow); else set.delete(cb.dataset.gshow); RA().setCfg({ gShow: [...set] }); if (tokenOk()) { lastPull = 0; push(false); } else RA().toast('Saved — tap 📅 Update to load the events', 'ok'); }; });
    el.querySelector('#gcTwo').onchange = (e) => RA().setCfg({ gTwoWay: e.target.checked });
    el.querySelector('#gcOff').onclick = async () => { if (await RA().confirmBox('Turn off Google Calendar?', 'New changes stop going to Google Calendar. The Remember-All calendar stays in your Google account — you can delete it in Google Calendar’s settings.', 'Turn off')) turnOff(); };
    el.querySelector('#gcNT').onchange = (e) => { RA().setCfg({ nTimed: +e.target.value }); kick(); };
    el.querySelector('#gcNA').onchange = (e) => { RA().setCfg({ nAllDay: +e.target.value }); kick(); };
  }

  global.GCal = { kick, push, renderCard, isOn, eventFor, evId, evIdOf, get status() { return status; } };
  document.addEventListener('click', (e) => { if (e.target.closest('#gcalPill')) push(true); });
})(window);
