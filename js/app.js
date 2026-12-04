/* =========================================================
   Remember-All — reminders (to-dos) and a payments log
   (checks / cash, paid or received) for business or personal.
   • Offline-first: everything is kept on this device in
     IndexedDB, encrypted with your password (AES-GCM, key
     from PBKDF2).
   • Optional cloud sync (js/sync.js) copies the already-
     encrypted records between your devices through Firebase.
   • Backups are plain .json files you download yourself.
   ========================================================= */
(function () {
  'use strict';
  const APP_VERSION = '2026.12.04a';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* =====================================================
     SMALL HELPERS
     ===================================================== */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const round2 = (n) => Math.round((+n + Number.EPSILON) * 100) / 100;
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const moneyFmt = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
  const money = (n) => moneyFmt.format(+n || 0);
  const pad = (n) => String(n).padStart(2, '0');
  const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => toISO(new Date());
  const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return toISO(d); };
  const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); };

  function toast(msg, kind = '', action) {
    const el = document.createElement('div'); el.className = 'toast ' + kind;
    el.innerHTML = `<span>${esc(msg)}</span>`;
    if (action && action.label) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = () => { action.fn(); el.remove(); }; el.appendChild(b); }
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), (action && action.ms) || (action ? 7000 : 3200));
  }
  let modalResolve = null;
  // while a pop-up is open the page behind it stays put (no scrolling, no taps)
  let lockN = 0, lockY = 0;
  function lockScroll() {
    if (lockN++) return;
    lockY = window.scrollY; const b = document.body.style;
    b.position = 'fixed'; b.top = -lockY + 'px'; b.left = '0'; b.right = '0'; b.width = '100%';
    document.documentElement.classList.add('locked');
  }
  function unlockScroll() {
    if (!lockN || --lockN) return;
    const b = document.body.style; b.position = ''; b.top = ''; b.left = ''; b.right = ''; b.width = '';
    document.documentElement.classList.remove('locked'); window.scrollTo(0, lockY);
  }
  function modal({ title, body, buttons = [] }) {
    return new Promise((resolve) => {
      if (modalResolve) { const r = modalResolve; modalResolve = null; r(null); }
      $('#modalTitle').textContent = title;
      const old = $('#modalBody'), b = old.cloneNode(false); old.replaceWith(b);
      if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
      const foot = $('#modalFoot'); foot.innerHTML = '';
      buttons.forEach((x) => {
        const el = document.createElement('button'); el.type = 'button'; el.className = 'btn ' + (x.cls || ''); el.textContent = x.label;
        el.onclick = async () => {
          if (x.validate) { const lbl = el.textContent; el.disabled = true; el.textContent = 'Working…'; let ok = false; try { ok = await x.validate(b); } finally { el.disabled = false; el.textContent = lbl; } if (!ok) return; }
          closeModal(x.value === undefined ? true : typeof x.value === 'function' ? x.value(b) : x.value);
        };
        foot.appendChild(el);
      });
      if ($('#modal').classList.contains('hidden')) lockScroll();
      $('#modal').classList.remove('hidden'); modalResolve = resolve; $('#modalBody').scrollTop = 0;
      setTimeout(() => { const f = $('input:not([type=checkbox]), select, textarea', b); if (f && matchMedia('(min-width: 641px)').matches) f.focus(); }, 30);
    });
  }
  function closeModal(v) { if (!$('#modal').classList.contains('hidden')) { $('#modal').classList.add('hidden'); unlockScroll(); } const r = modalResolve; modalResolve = null; if (r) r(v); }
  const confirmBox = (title, msg, ok = 'OK', danger = false) => modal({ title, body: `<p>${msg}</p>`, buttons: [{ label: 'Cancel', value: false, cls: 'btn-ghost' }, { label: ok, value: true, cls: danger ? 'btn-danger' : 'btn-primary' }] }).then((v) => v === true);

  /* =====================================================
     ENCRYPTED STORAGE (IndexedDB)
     ===================================================== */
  const DB = 'remember-all', enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (buf) => { const u = new Uint8Array(buf); let out = ''; for (let i = 0; i < u.length; i += 0x8000) out += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(out); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  function idb() {
    return new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function kvGet(k) { const d = await idb(); return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
  async function kvSet(k, v) { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
  async function kvDel(k) { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
  async function kvKeys(prefix) { const d = await idb(); return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => res(q.result.filter((k) => String(k).startsWith(prefix))); q.onerror = () => rej(q.error); }); }
  async function kvClear() { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').clear(); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
  async function deriveKey(pw, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, obj) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))); return { iv: b64(iv), ct: b64(ct) }; }
  async function open(key, box) { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct)); return JSON.parse(dec.decode(pt)); }
  async function makeMeta(pw) { const salt = crypto.getRandomValues(new Uint8Array(16)), key = await deriveKey(pw, salt); return { key, meta: { salt: b64(salt), check: await seal(key, 'ok'), created: Date.now() } }; }
  async function tryMeta(pw, meta) { const key = await deriveKey(pw, unb64(meta.salt)); await open(key, meta.check); return key; }

  let KEY = null;
  // gone = ids deleted (with when), dirty = ids changed here that the cloud hasn't got yet
  const D = { todos: [], pays: [], notes: [], gone: {}, dirty: {}, cfg: null, gcache: null, trash: [], photos: {}, prefs: { autoLock: 15 } };
  let saving = Promise.resolve();
  const persistNow = () => { if (!KEY) return saving; const { photos, ...rest } = D, snap = clone(rest), k = KEY; saving = saving.then(async () => kvSet('data', await seal(k, snap))).catch((e) => toast('Could not save: ' + e.message, 'err')); return saving; };
  const persist = debounce(persistNow, 200);
  const LISTS = ['todos', 'pays', 'notes'], KIND = { todos: 'todo', pays: 'pay', notes: 'note' }, NOTE_T = ['sec', 'grp', 'note'];
  function loadInto(d) { D.todos = (d.todos || []).filter((r) => !NOTE_T.includes(r.t)); D.notes = [...(d.notes || []), ...(d.todos || []).filter((r) => NOTE_T.includes(r.t))]; D.pays = d.pays || []; D.gone = d.gone || {}; D.dirty = d.dirty || {}; D.cfg = d.cfg || null; D.gcache = d.gcache || null; D.trash = d.trash || []; D.photos = {}; D.prefs = { autoLock: 15, ...(d.prefs || {}) }; }

  /* =====================================================
     LOCK SCREEN
     ===================================================== */
  /* ---------- HOW THIS DEVICE OPENS (chosen per device) ----------
     password: type it every time · bio: fingerprint/face/device PIN (a passkey on this device) · open: no lock.
     For bio and open, this device keeps the unlock key in its own storage (the key can be used here but never read out),
     so the device's own screen lock protects the app. */
  const unlockPref = async () => (await kvGet('unlock').catch(() => null)) || { mode: 'password' };
  const bioAvailable = async () => { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (_) { return false; } };
  async function finishUnlock(k) {
    KEY = k;
    const box = await kvGet('data'); loadInto(box ? await open(KEY, box) : {});
    await loadPhotos();
    enterApp(false);
  }
  async function deviceKey() { const k = await kvGet('devkey').catch(() => null); if (!k) return null; try { await open(k, (await kvGet('meta')).check); return k; } catch (_) { return null; } }
  async function bioUnlock(silent) {
    const u = await unlockPref(); if (u.mode !== 'bio' || !u.cred) return false;
    try {
      await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(u.cred) }], userVerification: 'required', timeout: 60000 } });
      const k = await deviceKey(); if (!k) { $('#lockErr').textContent = 'Please type your password this once (it was changed).'; return false; }
      await finishUnlock(k); return true;
    } catch (e) { if (!silent) $('#lockErr').textContent = e && e.name === 'NotAllowedError' ? 'Fingerprint / face unlock was cancelled — tap 👆 to try again, or type your password.' : 'Fingerprint / face unlock didn’t work: ' + (e.message || e); return false; }
  }
  async function setUnlockMode(m) {
    if (!KEY) return false;
    if (m === 'password') { await kvDel('devkey').catch(() => {}); await kvSet('unlock', { mode: 'password' }); return true; }
    if (m === 'open') { await kvSet('devkey', KEY); await kvSet('unlock', { mode: 'open' }); return true; }
    if (m === 'bio') {
      if (!(await bioAvailable())) { toast('This device has no fingerprint, face or screen-lock unlock that the browser can use.', 'err'); return false; }
      try {
        const cred = await navigator.credentials.create({ publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: 'Remember-All' },
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Remember-All on this device', displayName: 'Remember-All' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, attestation: 'none' } });
        await kvSet('devkey', KEY); await kvSet('unlock', { mode: 'bio', cred: b64(cred.rawId) }); return true;
      } catch (e) { toast(e && e.name === 'NotAllowedError' ? 'Fingerprint / face setup was cancelled.' : 'Couldn’t set up fingerprint / face unlock: ' + (e.message || e), 'err'); return false; }
    }
    return false;
  }

  let mode = 'unlock';
  async function showLock(manual) {
    if (window.Sync) Sync.stop();
    KEY = null; loadInto({});
    $('#app').classList.add('hidden'); $('#lock').classList.remove('hidden'); closeModal(null);
    $('#lockPass').value = ''; $('#lockConfirm').value = ''; $('#lockErr').textContent = '';
    const meta = await kvGet('meta').catch(() => null);
    mode = meta ? 'unlock' : 'setup';
    $('#lockConfirmWrap').classList.toggle('hidden', mode !== 'setup');
    $('#lockConfirm').required = mode === 'setup';
    $('#lockMsg').textContent = mode === 'setup' ? 'Welcome! Choose a password to lock your reminders and payments.' : 'Enter your password.';
    $('#lockBtn').textContent = mode === 'setup' ? 'Create & open' : 'Unlock';
    $('#lockNote').innerHTML = mode === 'setup'
      ? 'Write the password down — it can’t be recovered.' + (window.Sync && Sync.available() ? '<br><button type="button" class="btn btn-block lock-join" id="btnJoin">☁️ I already use Remember-All on another device</button>' : '')
      : '<button type="button" class="linklike" id="btnForgot">Forgot password?</button>';
    Orb.mount($('#lockOrb'), 150, 'calm');
    // quick unlock on this device
    const u = mode === 'unlock' ? await unlockPref() : { mode: 'password' };
    const bioBtn = $('#bioBtn'); if (bioBtn) bioBtn.classList.toggle('hidden', u.mode !== 'bio');
    if (u.mode === 'open' && !manual) { const k = await deviceKey(); if (k) { await finishUnlock(k); return; } }
    if (u.mode === 'bio') { $('#lockMsg').textContent = 'Unlock with your fingerprint or face — or type your password.'; setTimeout(() => bioUnlock(true), 250); return; }
    setTimeout(() => $('#lockPass').focus(), 50);
  }
  $('#lockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#lockPass').value, btn = $('#lockBtn');
    $('#lockErr').textContent = '';
    if (mode === 'setup') {
      if (pw.length < 4) { $('#lockErr').textContent = 'Use at least 4 characters.'; return; }
      if (pw !== $('#lockConfirm').value) { $('#lockErr').textContent = 'The two passwords don’t match.'; return; }
      btn.disabled = true;
      try {
        const m = await makeMeta(pw); KEY = m.key;
        await kvSet('meta', m.meta); await kvSet('data', await seal(KEY, D));
        enterApp(true);
      } catch (err) { $('#lockErr').textContent = 'Could not set up: ' + err.message; }
      btn.disabled = false; return;
    }
    btn.disabled = true; btn.textContent = 'Opening…';
    try {
      const k = await tryMeta(pw, await kvGet('meta'));
      const u = await unlockPref(); if (u.mode !== 'password') await kvSet('devkey', k); // keep quick unlock working after a password change
      await finishUnlock(k);
    } catch (_) { $('#lockErr').textContent = 'Wrong password. Try again.'; $('#lockPass').select(); }
    btn.disabled = false; btn.textContent = 'Unlock';
  });
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#btnJoin')) { Sync.joinFlow(); return; }
    if (e.target.closest('#bioBtn')) { $('#lockErr').textContent = ''; bioUnlock(false); return; }
    if (!e.target.closest('#btnForgot')) return;
    const body = `<p>Without the password nothing can be opened — not even by the developer.</p>
      <p>You can <b>erase everything on this device</b> and start fresh. If you use cloud sync, choose <b>“I already use Remember-All on another device”</b> afterwards and type the password you use there. Otherwise use <b>Settings → Restore</b> with a backup file.</p>
      <label class="field"><span>Type ERASE to confirm</span><input id="eraseIn" autocomplete="off"></label>`;
    const ok = await modal({ title: 'Forgot your password?', body, buttons: [{ label: 'Cancel', value: false, cls: 'btn-ghost' }, { label: 'Erase this device', cls: 'btn-danger', validate: (b) => $('#eraseIn', b).value.trim().toUpperCase() === 'ERASE' }] });
    if (!ok) return;
    await kvClear(); toast('Erased. Choose a new password, or join from another device.', 'ok'); showLock();
  });
  // photos (checks, receipts) are stored and synced one by one, so the main list stays small and quick
  async function loadPhotos() {
    D.photos = {};
    for (const k of await kvKeys('ph:').catch(() => [])) { try { const r = await open(KEY, await kvGet(k)); if (r && r.id) D.photos[r.id] = r; } catch (_) { /* ignore */ } }
  }
  async function savePhoto(rec) { D.photos[rec.id] = rec; if (KEY) await kvSet('ph:' + rec.id, await seal(KEY, rec)); }
  async function resealPhotos() { for (const p of Object.values(D.photos)) await kvSet('ph:' + p.id, await seal(KEY, p)); }
  function enterApp(first) {
    unlockPref().then((u) => { stayOpen = u.mode === 'open'; $('#btnLock').classList.toggle('hidden', stayOpen); });
    $('#lock').classList.add('hidden'); $('#app').classList.remove('hidden');
    lastAct = Date.now();
    let v = 'home'; try { v = sessionStorage.getItem('ra.view') || 'home'; } catch (_) { /* ignore */ }
    show(v);
    if (first) toast('All set! Add your first reminder 🔮', 'ok');
    else nudge();
    if (window.Sync) Sync.start();
    if (window.GCal) GCal.kick();
    startFx();
    setTimeout(dailySnapshot, 3000);
    // home-screen shortcuts: ?do=todo / pay / say / saypay / search
    const act = new URLSearchParams(location.search).get('do');
    if (act) {
      history.replaceState(null, '', location.pathname);
      setTimeout(() => { if (act === 'todo') todoDialog(null); else if (act === 'pay') payDialog(null, 'out'); else if (act === 'say') todoDialog(null, {}, true); else if (act === 'saypay') payDialog(null, 'out', undefined, undefined, true); else if (act === 'search') searchDialog(); else if (act === 'bday') todoDialog(null, { special: 'birthday', scope: 'personal', lead: 3 }); }, 400);
    }
  }
  // text size is chosen per device (phone and computer can differ)
  const ZOOMS = { s: 0.92, m: 1, l: 1.12, xl: 1.25 };
  const zoomKey = () => { try { return localStorage.getItem('ra.zoom') || 'm'; } catch (_) { return 'm'; } };
  function applyZoom() { document.body.style.zoom = ZOOMS[zoomKey()] === 1 ? '' : String(ZOOMS[zoomKey()] || 1); }
  applyZoom();
  // auto-lock after inactivity
  let lastAct = Date.now();
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach((ev) => addEventListener(ev, () => { lastAct = Date.now(); }, { passive: true }));
  let stayOpen = false;
  setInterval(() => { const m = +D.prefs.autoLock || 0; if (KEY && m && !stayOpen && Date.now() - lastAct > m * 60000) { showLock(); toast('Locked after inactivity'); } }, 20000);

  /* =====================================================
     DATA
     ===================================================== */
  const SCOPES = { business: ['💼', 'Business'], personal: ['🏠', 'Personal'] };
  const isMemo = (p) => p.type === 'memo';
  const realPays = () => D.pays.filter((p) => !isMemo(p)), memoList = () => D.pays.filter(isMemo);
  const invList = (p) => (Array.isArray(p.invoices) ? p.invoices : []).filter(Boolean);
  const invTxt = (p) => { const L = invList(p); return L.length ? (L.length > 1 ? 'Invoices ' : 'Invoice ') + L.map((x) => '#' + x).join(', ') : ''; };
  const cardTxt = (p) => p.method === 'card' && (p.cardBank || p.cardLast4) ? [p.cardBank || '', p.cardLast4 ? '••' + p.cardLast4 : ''].filter(Boolean).join(' ') : '';
  const METHODS = { cash: ['💵', 'Cash'], check: ['🧾', 'Check'], card: ['💳', 'Credit Card'], other: ['🔸', 'Other'] };
  const REPEATS = { none: 'Does not repeat', daily: 'Every day', weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' };
  const kick = () => { if (window.Sync) Sync.kick(); if (window.GCal) GCal.kick(); };
  // settings shared by all your devices (Google Calendar choices) — synced like a record
  function setCfg(patch) { D.cfg = { ...(D.cfg || {}), ...patch, id: 'cfg', updatedAt: Math.max(Date.now(), ((D.cfg || {}).updatedAt || 0) + 1) }; D.dirty.cfg = 1; persist(); if (window.Sync) Sync.kick(); }
  /* ---------- SNAPSHOTS: an encrypted copy of everything, kept on this device ----------
     automatic once a day + before anything risky; "Take a snapshot now" in Settings. Photos aren't copied (they stay until deleted for good). */
  const SNAP_KEEP = 25;
  async function takeSnapshot(reason) {
    if (!KEY) return;
    const at = Date.now(), body = { at, reason, todos: D.todos, pays: D.pays, notes: D.notes, trash: D.trash, cfg: D.cfg };
    try {
      await kvSet('snap:' + at, { at, reason, n: [D.todos.length, D.pays.length], box: await seal(KEY, body) });
      const keys = (await kvKeys('snap:')).sort(); // oldest first
      for (const k of keys.slice(0, Math.max(0, keys.length - SNAP_KEEP))) await kvDel(k);
    } catch (e) { console.warn('snapshot failed', e); }
  }
  async function listSnapshots() { const out = []; for (const k of (await kvKeys('snap:').catch(() => [])).sort().reverse()) { const v = await kvGet(k); if (v) out.push({ key: k, at: v.at, reason: v.reason, n: v.n || [0, 0] }); } return out; }
  async function readSnapshot(key) { const v = await kvGet(key); return open(KEY, v.box); }
  async function resealSnapshots(oldKey, newKey) {
    for (const k of await kvKeys('snap:').catch(() => [])) { try { const v = await kvGet(k); const b = await open(oldKey, v.box); await kvSet(k, { ...v, box: await seal(newKey, b) }); } catch (_) { /* ignore */ } }
  }
  async function dailySnapshot() {
    let last = ''; try { last = localStorage.getItem('ra.snapDay') || ''; } catch (_) { /* ignore */ }
    if (last === today()) return;
    try { localStorage.setItem('ra.snapDay', today()); } catch (_) { /* ignore */ }
    await takeSnapshot('daily');
  }
  async function restoreSnapshot(key, how) {
    const snap = await readSnapshot(key);
    await takeSnapshot('before restoring a snapshot');
    snap.notes = snap.notes || [];
    const now = Date.now(), inSnap = new Set([...snap.todos, ...snap.pays, ...snap.notes].map((r) => r.id));
    undoing = true; // one undo step is the snapshot taken just before
    try {
      if (how === 'replace') toTrash([...D.todos, ...D.pays, ...D.notes].filter((r) => !inSnap.has(r.id)).map((r) => r.id));
      let n = 0;
      [['todos', snap.todos], ['pays', snap.pays], ['notes', snap.notes]].forEach(([k, arr]) => arr.forEach((r) => {
        const cur = D[k].find((x) => x.id === r.id);
        if (how === 'replace' || !cur) { if (!cur || JSON.stringify({ ...cur, updatedAt: 0 }) !== JSON.stringify({ ...r, updatedAt: 0 })) { upsert(k, { ...clone(r), updatedAt: now }); n++; } }
      }));
      return n;
    } finally { undoing = false; }
  }
  async function restoreSnapshotLatest() { const L = await listSnapshots(); const s0 = L.find((x) => /^before /.test(x.reason)); if (s0) { const n = await restoreSnapshot(s0.key, 'replace'); toast(`Put back as it was (${n} changed)`, 'ok'); } }

  /* ---------- UNDO: every change can be taken back (↩ in the top bar, or Ctrl+Z) ---------- */
  const UNDO = []; let undoing = false, undoGroup = null;
  function whereIs(id) {
    for (const k of LISTS) { const r = D[k].find((x) => x.id === id); if (r) return { where: k, rec: clone(r) }; }
    const t = D.trash.find((x) => x.id === id); if (t) return { where: 'trash', entry: clone(t) };
    return { where: null };
  }
  function noteUndo(id, kind) {
    if (undoing) return;
    if (!undoGroup) { undoGroup = { kind, items: new Map(), at: Date.now() }; UNDO.push(undoGroup); if (UNDO.length > 40) UNDO.shift(); const g = undoGroup; setTimeout(() => { if (undoGroup === g) undoGroup = null; }, 0); }
    if (!undoGroup.items.has(id)) undoGroup.items.set(id, whereIs(id));
    paintUndo();
  }
  const titleOfPrev = (p) => { const r = p.rec || (p.entry && p.entry.rec); return r ? (r.title || r.name || (r.party ? (r.dir === 'in' ? 'from ' : 'to ') + r.party : r.t === 'note' ? noteHead(r) : 'item')) : 'item'; };
  function undoLabel(g) {
    if (!g) return '';
    const n = g.items.size, first = [...g.items.values()][0], what = n > 1 ? `${n} items` : `“${titleOfPrev(first)}”`;
    return g.kind === 'delete' ? `Undo delete of ${what}` : first.where === null ? `Undo adding ${what}` : `Undo change to ${what}`;
  }
  function paintUndo() { const b = $('#btnUndo'); if (!b) return; const g = UNDO[UNDO.length - 1]; b.classList.toggle('hidden', !g || !KEY); if (g) { b.title = undoLabel(g) + ' (Ctrl+Z)'; b.setAttribute('aria-label', b.title); } }
  function undoLast() {
    const g = UNDO.pop(); if (!g) { toast('Nothing to undo'); return; }
    undoing = true;
    try {
      [...g.items.entries()].reverse().forEach(([id, prev]) => {
        if (LISTS.includes(prev.where)) upsert(prev.where, clone(prev.rec));
        else if (prev.where === 'trash') toTrash([id], prev.entry.deletedAt);
        else toTrash([id]); // it was new: undoing the add puts it in Recently deleted
      });
    } finally { undoing = false; }
    toast(undoLabel(g).replace(/^Undo/, 'Undone:') + ' ↩', 'ok'); paintUndo();
  }
  function upsert(list, rec) {
    noteUndo(rec.id, 'change');
    rec.updatedAt = Math.max(Date.now(), (rec.updatedAt || 0) + 1);
    const L = D[list], i = L.findIndex((x) => x.id === rec.id); if (i >= 0) L[i] = rec; else L.push(rec);
    D.trash = D.trash.filter((t) => t.id !== rec.id);
    delete D.gone[rec.id]; D.dirty[rec.id] = 1; persist(); refresh(); kick();
  }
  /* ---------- RECENTLY DELETED: deleting moves things to a recycle bin for 30 days (synced to all devices) ---------- */
  const TRASH_DAYS = 30;
  function toTrash(ids, deletedAt) {
    const now = Date.now();
    ids.forEach((id) => {
      noteUndo(id, 'delete');
      for (const k of LISTS) {
        const i = D[k].findIndex((x) => x.id === id); if (i < 0) continue;
        const rec = D[k][i]; D[k].splice(i, 1);
        D.trash = D.trash.filter((t) => t.id !== id);
        D.trash.push({ id, list: k, rec, deletedAt: deletedAt || now, updatedAt: Math.max(now, (rec.updatedAt || 0) + 1) });
        D.dirty[id] = 1;
      }
    });
    persist(); refresh(); kick();
  }
  const dropIds = toTrash; // everything that "deletes" goes to Recently deleted first
  function restoreFromTrash(ids) {
    ids.forEach((id) => { const t = D.trash.find((x) => x.id === id); if (t) upsert(t.list, clone(t.rec)); });
  }
  function purge(ids) { // gone for good: also the photos of a payment
    const now = Date.now(), all = [...ids];
    D.trash.filter((t) => ids.includes(t.id)).forEach((t) => (t.rec.photos || []).forEach((x) => { all.push(x); attParts(x).forEach((y) => all.push(y)); }));
    all.forEach((id) => { if (D.photos[id]) { delete D.photos[id]; kvDel('ph:' + id).catch(() => {}); } D.gone[id] = now; D.dirty[id] = 1; });
    D.trash = D.trash.filter((t) => !ids.includes(t.id));
    persist(); refresh(); kick();
  }
  let purgedOn = '';
  function autoPurge() {
    if (purgedOn === today()) return; purgedOn = today();
    const old = D.trash.filter((t) => Date.now() - (t.deletedAt || 0) > TRASH_DAYS * 86400000).map((t) => t.id);
    if (old.length) purge(old);
  }
  function remove(list, rec, what) {
    if (!D[list].some((x) => x.id === rec.id)) return;
    toTrash([rec.id]);
    toast(`${what} moved to Recently deleted`, '', { label: 'Undo', fn: () => restoreFromTrash([rec.id]) });
  }
  function nextDue(iso, rep) {
    const d = new Date((iso || today()) + 'T12:00:00'), day = d.getDate();
    if (rep === 'daily') d.setDate(day + 1);
    else if (rep === 'weekly') d.setDate(day + 7);
    else if (rep === 'monthly' || rep === 'yearly') {
      d.setDate(1); if (rep === 'monthly') d.setMonth(d.getMonth() + 1); else d.setFullYear(d.getFullYear() + 1);
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); // Jan 31 → Feb 28
    }
    return toISO(d);
  }
  // a to-do can have one date (due) or a date range (due = start, end = last day)
  const endOf = (r) => (r.end && r.due && r.end > r.due ? r.end : r.due);
  function bucket(r) {
    if (r.done) return 'done';
    if (!r.due) return 'nodate';
    const td = today(), end = endOf(r);
    if (end < td) return 'overdue';
    if (r.due <= td) return 'today';
    return r.due <= addDays(td, 7) ? 'week' : 'later';
  }
  const ORDER = { overdue: 0, today: 1, week: 2, later: 3, nodate: 4, done: 5 };
  const sortTodos = (L) => L.sort((a, b) => (ORDER[bucket(a)] - ORDER[bucket(b)]) || ((b.star ? 1 : 0) - (a.star ? 1 : 0)) || String(a.due || '9').localeCompare(String(b.due || '9')) || String(a.time || '99').localeCompare(String(b.time || '99')) || (a.createdAt || 0) - (b.createdAt || 0));
  function counts(L = D.todos) { const c = { overdue: 0, today: 0, week: 0, open: 0 }; L.forEach((r) => { const b = bucket(r); if (b in c) c[b]++; if (!r.done) c.open++; }); return c; }
  const mood = () => { const c = counts(); return c.overdue ? 'hot' : c.today ? 'busy' : 'calm'; };
  const fmtTime = (hm) => { if (!hm) return ''; const [h, m] = hm.split(':').map(Number); const d = new Date(); d.setHours(h, m || 0, 0, 0); return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  const fmtDate = (iso, withYear) => new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { weekday: withYear ? undefined : 'short', month: 'short', day: 'numeric', year: withYear || iso.slice(0, 4) !== today().slice(0, 4) ? 'numeric' : undefined });
  const dayWord = (iso) => { const td = today(); return iso === td ? 'Today' : iso === addDays(td, 1) ? 'Tomorrow' : iso === addDays(td, -1) ? 'Yesterday' : fmtDate(iso); };
  const fmtDue = (r) => {
    if (!r.due) return '';
    const end = endOf(r);
    if (end !== r.due) {
      const td = today(), left = daysBetween(td, end);
      const tail = r.done ? '' : r.due <= td && end >= td ? (left === 0 ? ' · ends today' : ` · ${left} day${left === 1 ? '' : 's'} left`) : '';
      return `${dayWord(r.due)} → ${dayWord(end)}${r.time ? ' · ' + fmtTime(r.time) : ''}${tail}`;
    }
    return dayWord(r.due) + (r.time ? ' · ' + fmtTime(r.time) : '');
  };
  const sum = (L) => round2(L.reduce((s, p) => s + (+p.amount || 0), 0));
  const monthPays = () => realPays().filter((p) => (p.date || '').slice(0, 7) === today().slice(0, 7));
  const lastScope = () => { try { return localStorage.getItem('ra.scope') || 'business'; } catch (_) { return 'business'; } };
  const keepScope = (s) => { try { localStorage.setItem('ra.scope', s); } catch (_) { /* ignore */ } };

  // how a reminder's title is shown (birthdays get a cake and the age)
  function showTitle(r) {
    const y = r.born && r.due ? +r.due.slice(0, 4) - +r.born : 0;
    if (r.special === 'birthday') return `🎂 ${r.title}${y > 0 ? ` (turns ${y})` : ''}`;
    if (r.special === 'anniversary') return `💍 ${r.title}${y > 0 ? ` (${y} years)` : ''}`;
    return r.title;
  }
  // birthdays and anniversaries never go "overdue" — they move on to next year by themselves
  let rolledOn = '';
  function rollSpecials() {
    if (rolledOn === today()) return; rolledOn = today();
    D.todos.filter((r) => r.special && !r.done && r.due && endOf(r) < today()).forEach((r) => {
      const c = clone(r); let n = c.due; while (n < today()) n = nextDue(n, 'yearly'); c.due = n; c.end = ''; upsert('todos', c);
    });
  }
  async function payBill(r) {
    const b = r.bill || {};
    const saved = await payDialog(null, 'out', r.scope, today(), false, { party: b.party || '', amount: b.amount || '', method: b.method || 'check', memo: b.memo || r.title, cat: r.cat || '', billId: r.id });
    if (!saved) return;
    const c = clone(r);
    if (c.repeat && c.repeat !== 'none') { const len = c.end && c.due && c.end > c.due ? daysBetween(c.due, c.end) : 0; let n = nextDue(c.due || today(), c.repeat); while (addDays(n, len) < today()) n = nextDue(n, c.repeat); c.due = n; c.end = len ? addDays(n, len) : ''; c.lastDone = today(); }
    else { c.done = true; c.doneAt = Date.now(); }
    upsert('todos', c);
    toast(c.done ? `Bill paid ✓` : `Bill paid ✓ — next one ${fmtDue(c)}`, 'ok');
  }
  function toggleDone(id) {
    const r = D.todos.find((x) => x.id === id); if (!r) return;
    if (r.bill && !r.done) { payBill(r); return; }
    const before = clone(r), c = clone(r);
    if (!c.done && c.repeat && c.repeat !== 'none') {
      const len = c.end && c.due && c.end > c.due ? daysBetween(c.due, c.end) : 0;
      let n = nextDue(c.due, c.repeat); while (addDays(n, len) < today()) n = nextDue(n, c.repeat);
      c.due = n; c.end = len ? addDays(n, len) : ''; c.lastDone = today(); upsert('todos', c);
      toast(`Done ✓ — next one ${fmtDue(c)}`, 'ok', { label: 'Undo', fn: () => upsert('todos', before) }); return;
    }
    c.done = !c.done; c.doneAt = c.done ? Date.now() : null; upsert('todos', c);
    if (c.done) toast('Done ✓', 'ok', { label: 'Undo', fn: () => upsert('todos', before) });
  }

  /* =====================================================
     DIALOGS
     ===================================================== */
  const DEF_CATS = ['Rent', 'Utilities', 'Phone & internet', 'Supplies', 'Inventory', 'Shipping', 'Groceries', 'Car', 'Medical', 'Insurance', 'Taxes', 'Gifts', 'Other'];
  const cats = () => ((D.cfg && D.cfg.cats) || DEF_CATS);
  const catSelect = (val) => `<select name="cat"><option value="">— none —</option>${[...new Set([...cats(), ...(val ? [val] : [])])].map((c) => `<option${c === val ? ' selected' : ''}>${esc(c)}</option>`).join('')}<option value="__new">＋ New category…</option></select>`;
  function wireCat(body) {
    const sel = body.querySelector('[name=cat]'); if (!sel) return;
    sel.addEventListener('change', async () => {
      if (sel.value !== '__new') return;
      const name = (window.prompt('Name of the new category:') || '').trim();
      if (!name) { sel.value = ''; return; }
      if (!cats().includes(name)) setCfg({ cats: [...cats(), name] });
      const o = document.createElement('option'); o.textContent = name; sel.insertBefore(o, sel.lastElementChild); sel.value = name;
    });
  }
  // photos are shrunk on the phone before saving (about 100–300 KB each)
  async function shrinkPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That picture couldn’t be opened.')); i.src = url; });
      const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      let d = c.toDataURL('image/jpeg', 0.72); if (d.length > 420000) d = c.toDataURL('image/jpeg', 0.5);
      if (d.length > 520000) { const c2 = document.createElement('canvas'); c2.width = Math.round(c.width * 0.7); c2.height = Math.round(c.height * 0.7); c2.getContext('2d').drawImage(c, 0, 0, c2.width, c2.height); d = c2.toDataURL('image/jpeg', 0.6); }
      return d;
    } finally { URL.revokeObjectURL(url); }
  }
  /* ---------- PHONE + ADDRESS: tap a number to call, an address for directions ---------- */
  const isApple = /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && (/iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1);
  const telHref = (v) => { const d = String(v || '').replace(/(?!^\+)[^\d]/g, ''); return d.replace(/\D/g, '').length >= 3 ? 'tel:' + d : ''; };
  const mapHref = (v) => { const a = String(v || '').trim(); return a ? (isApple ? 'https://maps.apple.com/?daddr=' : 'https://www.google.com/maps/dir/?api=1&destination=') + encodeURIComponent(a) : ''; };
  const phoneHtml = (v) => { const h = telHref(v); return h ? `<a class="tlink" href="${esc(h)}">📞 ${esc(v)}</a>` : esc(v || ''); };
  const addrHtml = (v) => { const h = mapHref(v); return h ? `<a class="tlink" href="${esc(h)}" target="_blank" rel="noopener noreferrer">📍 ${esc(v).replace(/\n/g, '<br>')}</a>` : ''; };
  const contactBtns = (r) => `${r.phone && telHref(r.phone) ? `<a class="ic" href="${esc(telHref(r.phone))}" title="Call ${esc(r.phone)}" aria-label="Call ${esc(r.phone)}">📞</a>` : ''}${r.address ? `<a class="ic" href="${esc(mapHref(r.address))}" target="_blank" rel="noopener noreferrer" title="Directions to ${esc(r.address)}" aria-label="Directions">📍</a>` : ''}`;
  const contactFields = (r) => `<label class="field" data-bf="phone"><span>📞 Phone</span><input name="phone" type="tel" inputmode="tel" autocomplete="off" value="${esc(r.phone || '')}" placeholder="(optional)"></label>
      <label class="field" data-bf="address"><span>📍 Address</span><input name="address" data-mic autocomplete="off" value="${esc(r.address || '')}" placeholder="(optional) street, city"></label>`;

  /* ---------- ATTACHMENTS: pictures + documents (Word, PDF, Excel…), drag & drop, synced ----------
     a picture = one record {id, data}; a document = {id, file:true, name, mime, size, parts:[ids]} + parts {id, part, d}
     (split so each piece fits the cloud's 1 MB limit) */
  const MAX_FILE = 15 * 1024 * 1024, PART = 540000;
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const fileIcon = (name = '') => { const x = (name.split('.').pop() || '').toLowerCase(); return x === 'pdf' ? '📕' : /^docx?$|^rtf$|^odt$|^pages$/.test(x) ? '📘' : /^xlsx?$|^csv$|^ods$|^numbers$/.test(x) ? '📗' : /^pptx?$|^key$/.test(x) ? '📙' : /^txt$|^md$/.test(x) ? '📄' : /^zip$/.test(x) ? '🗜️' : '📎'; };
  const isPicFile = (f) => /^image\/(jpeg|png|webp|heic|heif|bmp)$/i.test(f.type) || (!f.type && /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
  const readDataURL = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('That file couldn’t be read.')); r.readAsDataURL(f); });
  function attParts(id) { const r = D.photos[id]; return r && r.file ? (r.parts || []) : []; }
  function dropAtt(id) { [...attParts(id), id].forEach((x) => { if (D.photos[x]) { delete D.photos[x]; kvDel('ph:' + x).catch(() => {}); } D.gone[x] = Date.now(); D.dirty[x] = 1; }); }
  function fileBlob(id) {
    const r = D.photos[id]; if (!r || !r.file) return null;
    const pieces = (r.parts || []).map((p) => D.photos[p] && D.photos[p].d); if (pieces.some((x) => x == null)) return null;
    const url = pieces.join(''), b64 = url.slice(url.indexOf(',') + 1), bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: r.mime || 'application/octet-stream' });
  }
  function openFile(id) { viewAtts([id]); }
  function openFileRaw(id) {
    const r = D.photos[id]; if (!r) { toast('That file hasn’t arrived on this device yet.', 'err'); return; }
    const b = fileBlob(id); if (!b) { toast('That file is still arriving on this device — try again in a moment.', 'err'); return; }
    if (/^application\/pdf$|^text\/plain$/.test(r.mime || '')) { const u = URL.createObjectURL(b), w = window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); if (w) return; }
    download(b, r.name || 'file');
  }
  /* ---------- ATTACHMENT VIEWER: see a picture, PDF, Word, Excel or text file inside the app — or download it ---------- */
  const loadLib = (src, name) => (window[name] ? Promise.resolve(window[name]) : new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = () => (window[name] ? res(window[name]) : rej(new Error('viewer missing'))); s.onerror = () => rej(new Error('The viewer couldn’t load — check your internet and try again.')); document.head.appendChild(s); }));
  const extOf = (n) => (String(n || '').split('.').pop() || '').toLowerCase();
  const dataUrlBlob = (d, type) => { const b = atob(d.slice(d.indexOf(',') + 1)), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Blob([u], { type: type || (d.slice(5, d.indexOf(';')) || 'application/octet-stream') }); };
  // an attachment, saved (id) or still in an open dialog ({rec})
  function attItem(idOrRec, i) {
    const r = typeof idOrRec === 'string' ? D.photos[idOrRec] : idOrRec; if (!r) return null;
    const pic = !r.file;
    return { pic, name: pic ? `Picture ${i + 1}.jpg` : r.name || 'file', mime: pic ? 'image/jpeg' : r.mime, size: r.size, data: pic ? r.data : null,
      blob: () => (pic ? dataUrlBlob(r.data, 'image/jpeg') : r.parts ? fileBlob(r.id) : r.data ? dataUrlBlob(r.data, r.mime) : null) };
  }
  // PDF: draw every page with PDF.js (works on phones, where browsers can't show a PDF inside the app)
  async function showPdf(body, blob, ov) {
    const L = await loadLib('lib/viewers/pdf.min.js', 'pdfjsLib');
    L.GlobalWorkerOptions.workerSrc = 'lib/viewers/pdf.worker.min.js';
    const doc = await L.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
    let zoom = 1;
    body.innerHTML = `<div class="v-pdfbar"><button type="button" class="v-btn" data-pz="-">−</button><span data-pzl>Fit</span><button type="button" class="v-btn" data-pz="+">＋</button><span class="v-pages">${doc.numPages} page${doc.numPages === 1 ? '' : 's'}</span></div><div class="v-pdf"></div>`;
    const wrap = body.querySelector('.v-pdf');
    const draw = async () => {
      wrap.innerHTML = ''; const avail = Math.min(body.clientWidth - 24, 1100), dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) { const c = document.createElement('canvas'); c.className = 'v-page'; c.dataset.p = i; wrap.appendChild(c); pages.push(c); }
      const render = async (c) => {
        if (c.dataset.done) return; c.dataset.done = 1;
        const pg = await doc.getPage(+c.dataset.p), base = pg.getViewport({ scale: 1 }), scale = (avail / base.width) * zoom, vp = pg.getViewport({ scale: scale * dpr });
        c.width = vp.width; c.height = vp.height; c.style.width = Math.round(vp.width / dpr) + 'px'; c.style.height = Math.round(vp.height / dpr) + 'px';
        await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      };
      // size every page first (so scrolling is steady), then draw the ones on screen
      const p1 = (await doc.getPage(1)).getViewport({ scale: 1 }), w = (avail * zoom), h = w * (p1.height / p1.width);
      pages.forEach((c) => { c.style.width = Math.round(w) + 'px'; c.style.height = Math.round(h) + 'px'; });
      const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) render(e.target); }), { root: body, rootMargin: '600px 0px' });
      pages.forEach((c) => io.observe(c));
    };
    body.querySelector('.v-pdfbar').onclick = (e) => { const b = e.target.closest('[data-pz]'); if (!b) return; zoom = Math.min(4, Math.max(0.5, zoom * (b.dataset.pz === '+' ? 1.25 : 0.8))); body.querySelector('[data-pzl]').textContent = Math.abs(zoom - 1) < 0.01 ? 'Fit' : Math.round(zoom * 100) + '%'; draw(); };
    await draw();
  }
  function viewAtts(list, start = 0) {
    const items = list.map(attItem).filter(Boolean); if (!items.length) { toast('That hasn’t arrived on this device yet.', 'err'); return; }
    let i = Math.min(start, items.length - 1), url = null;
    const ov = document.createElement('div'); ov.className = 'viewer'; lockScroll(); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = `<div class="v-bar"><button type="button" class="v-btn" data-v-prev aria-label="Previous">‹</button><span class="v-name"></span><button type="button" class="v-btn" data-v-next aria-label="Next">›</button>
      <span class="v-sp"></span><button type="button" class="v-btn v-pill" data-v-tab title="Open in a new browser tab">↗<span class="vt"> New tab</span></button><button type="button" class="v-btn v-pill" data-v-dl title="Download">⬇<span class="vt"> Download</span></button><button type="button" class="v-btn" data-v-close aria-label="Close">✕</button></div>
      <div class="v-body"></div>`;
    document.body.appendChild(ov);
    const body = ov.querySelector('.v-body');
    const close = () => { if (url) URL.revokeObjectURL(url); ov.remove(); unlockScroll(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } else if (e.key === 'ArrowRight' && items.length > 1) { i = (i + 1) % items.length; paint(); } else if (e.key === 'ArrowLeft' && items.length > 1) { i = (i - 1 + items.length) % items.length; paint(); } };
    document.addEventListener('keydown', onKey, true);
    const cant = (it, why) => `<div class="v-cant"><div class="v-big">${fileIcon(it.name)}</div><b>${esc(it.name)}</b><p class="muted">${why}</p><button type="button" class="btn btn-primary" data-v-dl>⬇ Download to open it</button></div>`;
    const paint = async () => {
      const it = items[i]; if (url) { URL.revokeObjectURL(url); url = null; }
      ov.querySelector('.v-name').textContent = `${it.name}${items.length > 1 ? `  (${i + 1} of ${items.length})` : ''}`;
      $$('[data-v-prev],[data-v-next]', ov).forEach((b) => b.classList.toggle('hidden', items.length < 2));
      const blob = it.blob(); if (!blob) { body.innerHTML = cant(it, 'This file is still arriving on this device — try again in a moment.'); return; }
      const x = extOf(it.name), mime = it.mime || blob.type || '';
      ov.querySelector('[data-v-tab]').classList.toggle('hidden', !(it.pic || /pdf|^text\//.test(mime) || x === 'pdf' || x === 'txt'));
      body.innerHTML = '<p class="muted v-wait">Opening…</p>';
      try {
        if (it.pic || /^image\/(png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(mime)) { url = URL.createObjectURL(blob); body.innerHTML = `<img class="v-img" src="${url}" alt="${esc(it.name)}">`; }
        else if (x === 'pdf' || mime === 'application/pdf') await showPdf(body, blob, ov);
        else if (x === 'docx') { const m = await loadLib('lib/viewers/mammoth.browser.min.js', 'mammoth'); const r = await m.convertToHtml({ arrayBuffer: await blob.arrayBuffer() }); body.innerHTML = `<article class="v-doc">${r.value || '<p class="muted">(This document is empty.)</p>'}</article>`; $$('.v-doc a', body).forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; }); $$('.v-doc script', body).forEach((s) => s.remove()); }
        else if (/^(xlsx|xlsm|xls|ods|csv|tsv)$/.test(x)) {
          const XL = await loadLib('lib/viewers/xlsx.full.min.js', 'XLSX'); const wb = XL.read(new Uint8Array(await blob.arrayBuffer()), { type: 'array' });
          const tabs = wb.SheetNames; let s = 0;
          const show = () => { body.innerHTML = `${tabs.length > 1 ? `<div class="v-tabs">${tabs.map((n, k) => `<button type="button" class="bullet${k === s ? ' on' : ''}" data-v-sheet="${k}">${esc(n)}</button>`).join('')}</div>` : ''}<div class="v-sheet">${XL.utils.sheet_to_html(wb.Sheets[tabs[s]], { editable: false })}</div>`; $$('.v-sheet script', body).forEach((z) => z.remove()); };
          body.onclick = (e) => { const b = e.target.closest('[data-v-sheet]'); if (b) { s = +b.dataset.vSheet; show(); } };
          show();
        } else if (/^text\//.test(mime) || /^(txt|md|json|log|xml|html?)$/.test(x)) { const t = await blob.text(); body.innerHTML = `<pre class="v-text"></pre>`; body.querySelector('pre').textContent = t.slice(0, 400000); }
        else body.innerHTML = cant(it, x === 'doc' ? 'Older Word files (.doc) can’t be shown inside the app.' : /^pptx?$/.test(x) ? 'PowerPoint files can’t be shown inside the app.' : 'This kind of file can’t be shown inside the app.');
      } catch (err) { body.innerHTML = cant(it, esc(err.message || 'This file couldn’t be shown.')); }
    };
    ov.addEventListener('click', (e) => {
      if (e.target === ov || e.target.closest('[data-v-close]')) { close(); return; }
      if (e.target.closest('[data-v-prev]')) { i = (i - 1 + items.length) % items.length; paint(); return; }
      if (e.target.closest('[data-v-next]')) { i = (i + 1) % items.length; paint(); return; }
      if (e.target.closest('[data-v-dl]')) { const it = items[i], b = it.blob(); if (b) download(b, it.name); else toast('Still arriving — try again in a moment.', 'err'); return; }
      if (e.target.closest('[data-v-tab]')) { const it = items[i], b = it.blob(); if (!b) return; const u = URL.createObjectURL(extOf(it.name) === 'pdf' ? new Blob([b], { type: 'application/pdf' }) : b); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 120000); }
    });
    paint();
  }
  // the drop area used in payment, credit memo and note dialogs
  function attachBox(host, ids, label) {
    const items = (ids || []).map((id) => ({ id, old: true }));
    let work = Promise.resolve(), busy = 0;
    host.innerHTML = `<div class="att-drop" data-att-drop><div class="ph-thumbs att-list"></div>
      <div class="att-cta"><button type="button" class="btn btn-sm" data-att-add>📎 ${esc(label)}</button><span class="muted small att-hint">or drag & drop pictures and documents here (Word, PDF, Excel…)</span></div></div>`;
    const zone = host.querySelector('[data-att-drop]'), list = host.querySelector('.att-list'), btn = host.querySelector('[data-att-add]');
    const recOf = (it) => it.rec || D.photos[it.id];
    const paint = () => {
      list.innerHTML = items.map((it, i) => {
        const r = recOf(it);
        if (!r) return `<span class="att-file muted"><span>⏳</span><b>Still arriving…</b><button type="button" class="x" data-att-del="${i}" aria-label="Remove">✕</button></span>`;
        if (r.file) return `<span class="att-file"><button type="button" class="linklike" data-att-open="${i}" title="View">${fileIcon(r.name)} <b>${esc(r.name)}</b></button><em>${kb(r.size || 0)}</em><button type="button" class="att-mini" data-att-open="${i}" title="View" aria-label="View ${esc(r.name)}">👁</button><button type="button" class="att-mini" data-att-dl="${i}" title="Download" aria-label="Download ${esc(r.name)}">⬇</button><button type="button" class="x" data-att-del="${i}" aria-label="Remove ${esc(r.name)}">✕</button></span>`;
        return `<span class="ph-t"><img src="${r.data}" alt="Picture ${i + 1}" data-att-open="${i}" title="View"><button type="button" class="x" data-att-del="${i}" aria-label="Remove picture">✕</button></span>`;
      }).join('');
      btn.disabled = !!busy; btn.textContent = busy ? '⏳ Adding…' : '📎 ' + label;
    };
    const add = (files) => {
      files = [...(files || [])].slice(0, 10); if (!files.length) return;
      busy++; paint();
      work = work.then(async () => {
        for (const f of files) {
          try {
            if (isPicFile(f)) items.push({ id: uid(), rec: { data: await shrinkPhoto(f) } });
            else if (f.size > MAX_FILE) toast(`“${f.name}” is ${kb(f.size)} — files up to ${kb(MAX_FILE)} can be added.`, 'err');
            else items.push({ id: uid(), rec: { file: true, name: f.name || 'file', mime: f.type || 'application/octet-stream', size: f.size, data: await readDataURL(f) } });
          } catch (x) { toast(x.message || 'That file couldn’t be added.', 'err'); }
        }
      }).finally(() => { busy--; paint(); });
    };
    host.addEventListener('click', (e) => {
      const d = e.target.closest('[data-att-del]'); if (d) { items.splice(+d.dataset.attDel, 1); paint(); return; }
      const o = e.target.closest('[data-att-open]'); if (o) { const k = +o.dataset.attOpen, L = items.map((it) => (it.rec ? it.rec : it.id)).filter((x) => typeof x !== 'string' || D.photos[x]); viewAtts(L, Math.max(0, L.indexOf(items[k].rec || items[k].id))); return; }
      const dl = e.target.closest('[data-att-dl]'); if (dl) { const it = attItem(items[+dl.dataset.attDl].rec || items[+dl.dataset.attDl].id, +dl.dataset.attDl), b = it && it.blob(); if (b) download(b, it.name); else toast('Still arriving — try again in a moment.', 'err'); return; }
      if (e.target.closest('[data-att-add]')) {
        const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true;
        inp.onchange = () => add(inp.files);
        document.body.appendChild(inp); inp.style.display = 'none'; setTimeout(() => inp.remove(), 60000); inp.click();
      }
    });
    let depth = 0;
    zone.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; zone.classList.add('over'); });
    zone.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    zone.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; zone.classList.remove('over'); } });
    zone.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; zone.classList.remove('over'); add(e.dataTransfer && e.dataTransfer.files); });
    // a file dropped anywhere on the dialog goes here too, and so does a pasted picture
    const dlg = host.closest('.modal') || host.parentElement;
    const anyDrop = (e) => { if (!document.body.contains(host)) return; if (zone.contains(e.target)) return; if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); if (e.type === 'drop') add(e.dataTransfer.files); else zone.classList.add('over'); } };
    host.ownerDocument.addEventListener('dragover', anyDrop); host.ownerDocument.addEventListener('drop', anyDrop);
    const onPaste = (e) => { if (!document.body.contains(host)) return; const f = [...((e.clipboardData && e.clipboardData.files) || [])]; if (f.length) { e.preventDefault(); add(f); } };
    document.addEventListener('paste', onPaste);
    const cleanup = () => { host.ownerDocument.removeEventListener('dragover', anyDrop); host.ownerDocument.removeEventListener('drop', anyDrop); document.removeEventListener('paste', onPaste); };
    void dlg;
    paint();
    return {
      wait: () => work,
      cleanup,
      // save new ones (split documents into pieces), forget removed ones; returns the ids to keep on the record
      async save(ownerId) {
        await work; cleanup();
        const keep = new Set(items.map((x) => x.id));
        (ids || []).filter((x) => !keep.has(x)).forEach(dropAtt);
        const out = [];
        for (const it of items) {
          if (it.old) { out.push(it.id); continue; }
          const now = Date.now();
          try {
            if (it.rec.file) {
              const d = it.rec.data, parts = [];
              for (let i = 0, n = 0; i < d.length; i += PART, n++) { const pid = it.id + '_p' + n; await savePhoto({ id: pid, owner: it.id, part: n, d: d.slice(i, i + PART), updatedAt: now }); D.dirty[pid] = 1; delete D.gone[pid]; parts.push(pid); }
              await savePhoto({ id: it.id, owner: ownerId, file: true, name: it.rec.name, mime: it.rec.mime, size: it.rec.size, parts, updatedAt: now });
            } else await savePhoto({ id: it.id, owner: ownerId, payId: ownerId, data: it.rec.data, updatedAt: now });
            D.dirty[it.id] = 1; delete D.gone[it.id]; out.push(it.id);
          } catch (x) { toast('Saved, but an attachment couldn’t be: ' + (x.message || x), 'err'); }
        }
        return out;
      },
    };
  }
  function viewPhotos(ids, start = 0) {
    const all = ids.map((x) => D.photos[x]).filter(Boolean), list = all.filter((x) => !x.file), files = all.filter((x) => x.file);
    if (!all.length) { toast('That hasn’t arrived on this device yet.', 'err'); return; }
    modal({ title: '📎 Attachments', body: `${files.length ? `<div class="att-files">${files.map((f) => `<button type="button" class="att-file big" data-att-file="${esc(f.id)}">${fileIcon(f.name)} <b>${esc(f.name)}</b><em>${kb(f.size || 0)} · tap to open</em></button>`).join('')}</div>` : ''}<div class="ph-view">${list.map((p, i) => `<figure${i === start ? ' id="phStart"' : ''}><img src="${p.data}" alt="Photo ${i + 1}"><figcaption class="muted small">${esc(new Date(p.updatedAt || Date.now()).toLocaleDateString())}</figcaption></figure>`).join('')}</div>`, buttons: [{ label: 'Close', value: null, cls: 'btn-primary' }] });
    setTimeout(() => { const f = $('#phStart'); if (f) f.scrollIntoView({ block: 'start' }); }, 50);
  }
  const LEADS = [[0, 'On the day'], [1, '1 day before'], [2, '2 days before'], [3, '3 days before'], [7, '1 week before'], [14, '2 weeks before'], [30, '1 month before']];

  const opt = (map, v) => Object.entries(map).map(([k, x]) => `<option value="${k}"${k === v ? ' selected' : ''}>${Array.isArray(x) ? x.join(' ') : esc(x)}</option>`).join('');
  // "🎤 Say it" bar at the top of a dialog: listens, shows the words, then fills the form
  function sayBar(body, hint, apply) {
    if (!window.Voice || !Voice.supported) return null;
    const bar = document.createElement('div'); bar.className = 'say';
    bar.innerHTML = `<button type="button" class="btn say-btn">🎤 Say it</button><span class="say-txt muted small">${esc(hint)}</span>`;
    body.prepend(bar);
    const btn = bar.querySelector('button'), txt = bar.querySelector('.say-txt');
    const go = () => {
      if (btn.classList.contains('on')) { Voice.stop(); return; }
      btn.classList.add('on'); btn.textContent = '■ Stop'; txt.textContent = 'Listening… speak now';
      Voice.listen({ onText: (t) => { txt.textContent = '“' + t + '”'; }, onEnd: (t, err) => {
        btn.classList.remove('on'); btn.textContent = '🎤 Say it';
        if (err) { txt.textContent = err; return; }
        if (!t) { txt.textContent = 'Didn’t catch that — tap 🎤 Say it and try again.'; return; }
        txt.textContent = '“' + t + '” — check the fields below.'; apply(t);
      } });
    };
    btn.onclick = go;
    return go;
  }
  async function todoDialog(rec, preset = {}, listenNow = false) {
    const r = rec ? clone(rec) : { id: uid(), title: '', notes: '', due: '', end: '', time: '', scope: lastScope(), repeat: 'none', done: false, createdAt: Date.now(), ...preset };
    const steps = clone(r.steps || []);
    const bill = { amount: '', method: 'check', party: '', ...(r.bill || {}) };
    const body = document.createElement('div');
    body.innerHTML = `<div class="form-grid">
      <label class="field span-2"><span data-tlabel>What to remember *</span><input name="title" data-mic value="${esc(r.title)}" placeholder="e.g. Pay the water bill, vacation, call the dentist"></label>
      <label class="field"><span>Kind</span><select name="special"><option value="">🔮 Reminder</option><option value="birthday"${r.special === 'birthday' ? ' selected' : ''}>🎂 Birthday</option><option value="anniversary"${r.special === 'anniversary' ? ' selected' : ''}>💍 Anniversary</option></select></label>
      <label class="field" data-born><span>Year born / started (optional)</span><input name="born" inputmode="numeric" placeholder="e.g. 1985" value="${esc(r.born || '')}"></label>
      <label class="field"><span data-dlabel>Date (or first day)</span><input type="date" name="due" value="${esc(r.due || '')}"></label>
      <label class="field" data-endf><span>Until (optional — for a date range)</span><input type="date" name="end" value="${esc(r.end || '')}"></label>
      <label class="field"><span>Time (optional)</span><input type="time" name="time" value="${esc(r.time || '')}"></label>
      <label class="field"><span>For</span><select name="scope">${opt(SCOPES, r.scope)}</select></label>
      <label class="field" data-rep data-bf="repeat"><span>Repeats</span><select name="repeat">${opt(REPEATS, r.repeat || 'none')}</select></label>
      <label class="field" data-bf="lead"><span>Remind me</span><select name="lead">${LEADS.map(([v, l]) => `<option value="${v}"${+(r.lead || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field" data-bf="cat"><span>Category</span>${catSelect(r.cat || '')}</label>
      <label class="field tog star-tog" data-bf="star"><input type="checkbox" name="star" ${r.star ? 'checked' : ''}> ⭐ Important (shows first)</label>
      ${contactFields(r)}
      ${cxForm('todo', r)}
      <label class="field span-2" data-bf="notes"><span>Notes</span><textarea name="notes" data-mic rows="2" placeholder="Details…">${esc(r.notes || '')}</textarea></label>
    </div>
    <div class="muted small" data-quick>Quick date: <button type="button" class="linklike" data-d="0">Today</button> · <button type="button" class="linklike" data-d="1">Tomorrow</button> · <button type="button" class="linklike" data-d="7">Next week</button> · <button type="button" class="linklike" data-wk>This week (range)</button> · <button type="button" class="linklike" data-d="">No date</button></div>
    <details class="more" open data-bf="steps"><summary>☑️ Checklist${steps.length ? ` (${steps.filter((x) => x.done).length}/${steps.length})` : ''}</summary>
      <div class="steps-edit"></div><div class="addrow"><input data-step-new data-mic placeholder="Add a step and press Enter"><button type="button" class="btn btn-sm" data-step-add>＋ Add</button></div></details>
    <details class="more" open data-billbox data-bf="bill"><summary>💵 It’s a bill — pay it from here</summary>
      <label class="tog"><input type="checkbox" name="isBill" ${r.bill ? 'checked' : ''}> This reminder is a bill. Ticking it opens the payment, ready to save.</label>
      <div class="form-grid" style="margin-top:8px"><label class="field"><span>Amount</span><input name="bAmount" inputmode="decimal" placeholder="0.00" value="${esc(bill.amount)}"></label>
      <label class="field"><span>Paid by</span><select name="bMethod">${opt(METHODS, bill.method)}</select></label>
      <label class="field span-2"><span>Pay to</span><input name="bParty" data-mic placeholder="Person or company" value="${esc(bill.party)}"></label></div></details>
    <div class="field" data-att data-bf="att"></div>
    <p class="err small" data-err></p>`;
    const F = (n) => body.querySelector(`[name="${n}"]`);
    const paintKind = () => {
      const sp = F('special').value;
      body.querySelector('[data-born]').classList.toggle('hidden', !sp);
      body.querySelector('[data-endf]').classList.toggle('hidden', !!sp);
      body.querySelector('[data-rep]').classList.toggle('hidden', !!sp);
      body.querySelector('[data-billbox]').classList.toggle('hidden', !!sp);
      body.querySelector('[data-tlabel]').textContent = sp === 'birthday' ? 'Whose birthday? *' : sp === 'anniversary' ? 'Whose anniversary? *' : 'What to remember *';
      body.querySelector('[data-dlabel]').textContent = sp ? 'Date (any year)' : 'Date (or first day)';
      if (sp && F('lead').value === '0' && !rec) F('lead').value = '3';
    };
    F('special').addEventListener('change', paintKind); paintKind(); bfApply(body, 'todo');
    const att = attachBox(body.querySelector('[data-att]'), r.photos, 'Add a picture or document');
    const se = body.querySelector('.steps-edit');
    const paintSteps = () => { se.innerHTML = steps.map((x, i) => `<div class="step-e"><input type="checkbox" data-si="${i}" ${x.done ? 'checked' : ''}><input data-st="${i}" value="${esc(x.t)}"><button type="button" class="x" data-sd="${i}" aria-label="Remove step">✕</button></div>`).join(''); };
    paintSteps();
    const addStep = () => { const i = body.querySelector('[data-step-new]'); const t = i.value.trim(); if (!t) return; steps.push({ t, done: false }); i.value = ''; paintSteps(); i.focus(); };
    body.addEventListener('click', (e) => { if (e.target.closest('[data-step-add]')) addStep(); const d = e.target.closest('[data-sd]'); if (d) { steps.splice(+d.dataset.sd, 1); paintSteps(); } });
    body.addEventListener('change', (e) => { if (e.target.matches('[data-si]')) steps[+e.target.dataset.si].done = e.target.checked; });
    body.addEventListener('input', (e) => { if (e.target.matches('[data-st]')) steps[+e.target.dataset.st].t = e.target.value; });
    body.querySelector('[data-step-new]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); addStep(); } });
    body.querySelector('[data-quick]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-d], [data-wk]'); if (!b) return;
      if (b.dataset.wk !== undefined) { const d = new Date(today() + 'T12:00:00'); F('due').value = today(); d.setDate(d.getDate() + ((7 - d.getDay()) % 7)); F('end').value = toISO(d); return; }
      F('due').value = b.dataset.d === '' ? '' : addDays(today(), +b.dataset.d); if (b.dataset.d === '') F('end').value = '';
    });
    wireCat(body);
    const say = sayBar(body, 'e.g. “Pay the water bill next Friday at 3 pm, personal” or “Vacation from Dec 20 to Dec 27”', (t) => {
      const x = Voice.parseTodo(t, today());
      if (x.title) F('title').value = x.title;
      if (x.due) F('due').value = x.due; if (x.end) F('end').value = x.end; if (x.time) F('time').value = x.time;
      if (x.scope) F('scope').value = x.scope; if (x.repeat !== 'none') F('repeat').value = x.repeat;
      if (/\bbirthday\b/i.test(t)) { F('special').value = 'birthday'; F('title').value = x.title.replace(/[’']s birthday|\bbirthday\b/i, '').trim(); paintKind(); }
    });
    if (window.Voice) Voice.attach(body);
    if (listenNow && say) setTimeout(say, 250);
    const ok = await modal({ title: rec ? 'Edit reminder' : preset.special === 'birthday' ? '🎂 New birthday' : '🔮 New reminder', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' },
      { label: rec ? 'Save' : 'Add', cls: 'btn-primary', validate: (b) => {
        const i = b.querySelector('[name=title]'), er = b.querySelector('[data-err]'); er.textContent = '';
        if (!i.value.trim()) { i.focus(); return false; }
        const sp = F('special').value;
        if (sp && !F('due').value) { er.textContent = 'Pick the date.'; return false; }
        if (!sp && F('end').value && !F('due').value) { er.textContent = 'Pick the first day too.'; return false; }
        if (!sp && F('end').value && F('end').value < F('due').value) { er.textContent = '“Until” is before the first day.'; return false; }
        if (F('isBill').checked && !sp && num(F('bAmount').value) === null && F('bAmount').value.trim()) { er.textContent = 'The bill amount isn’t a number.'; return false; }
        return true;
      } }] });
    if (!ok) { att.cleanup(); return; }
    r.photos = await att.save(r.id);
    const f = (n) => F(n).value, sp = f('special');
    Object.assign(r, { title: f('title').trim(), special: sp, due: f('due'), end: !sp && f('due') && f('end') > f('due') ? f('end') : '', time: f('due') ? f('time') : '', scope: f('scope'),
      repeat: sp ? 'yearly' : f('repeat'), notes: f('notes').trim(), phone: f('phone').trim(), address: f('address').trim(), cx: cxRead(body, 'todo', r.cx), lead: +f('lead') || 0, cat: f('cat') === '__new' ? '' : f('cat'), star: F('star').checked,
      steps: steps.filter((x) => x.t.trim()).map((x) => ({ t: x.t.trim(), done: !!x.done })) });
    if (sp) { r.born = /^\d{4}$/.test(f('born').trim()) ? f('born').trim() : ''; let n = r.due; while (n < today()) n = nextDue(n, 'yearly'); r.due = n; if (!rec && r.scope === 'business' && !preset.scope) r.scope = 'personal'; }
    else delete r.born;
    if (!sp && F('isBill').checked) r.bill = { amount: num(f('bAmount')) === null ? '' : round2(num(f('bAmount'))), method: f('bMethod'), party: f('bParty').trim() }; else delete r.bill;
    if (r.repeat !== 'none' && !r.due) r.due = today();
    keepScope(r.scope); upsert('todos', r);
    if (!rec) toast(sp === 'birthday' ? 'Birthday saved 🎂' : 'Reminder saved 🔮', 'ok');
  }
  const invInput = (v, i) => `<div class="inv-row"><input name="inv${i}" autocomplete="off" value="${esc(v)}" placeholder="${i ? 'Another invoice #' : 'e.g. 10452'}" aria-label="Invoice number"><button type="button" class="ic x" data-inv-del title="Remove this invoice" aria-label="Remove invoice">✕</button></div>`;
  async function payDialog(rec, dir = 'out', scope, date, listenNow = false, preset = {}) {
    const r = rec ? clone(rec) : { id: uid(), dir, method: 'check', amount: '', date: date || today(), party: '', checkNo: '', memo: '', cat: '', scope: scope || lastScope(), createdAt: Date.now(), ...preset };
    const memoMode = isMemo(r); if (memoMode && !r.status) r.status = 'open';
    const parties = [...new Set(D.pays.map((p) => p.party).filter(Boolean))].sort();
    const nextCheck = (() => { const n = realPays().filter((p) => p.method === 'check' && p.dir === 'out' && /^\d+$/.test(p.checkNo || '')).map((p) => +p.checkNo); return n.length ? String(Math.max(...n) + 1) : ''; })();
    const body = document.createElement('div');
    body.innerHTML = `<div class="segs">
        ${memoMode ? `<div class="seg" data-name="dir"><button type="button" data-v="in">⬇ Credit I received</button><button type="button" data-v="out">⬆ Credit I issued</button></div>
        <div class="seg" data-name="status"><button type="button" data-v="open">○ Open</button><button type="button" data-v="applied">✓ Applied / used</button></div>`
        : `<div class="seg" data-name="dir"><button type="button" data-v="out">⬆ I paid</button><button type="button" data-v="in">⬇ I received</button></div>
        <div class="seg" data-name="method">${Object.entries(METHODS).map(([k, [i, l]]) => `<button type="button" data-v="${k}">${i} ${l}</button>`).join('')}</div>`}
        <div class="seg" data-name="scope">${Object.entries(SCOPES).map(([k, [i, l]]) => `<button type="button" data-v="${k}">${i} ${l}</button>`).join('')}</div>
      </div>
      <div class="form-grid">
        <label class="field"><span>Amount *</span><input name="amount" inputmode="decimal" placeholder="0.00" value="${r.amount === '' ? '' : esc(r.amount)}"></label>
        <label class="field"><span>Date</span><input type="date" name="date" value="${esc(r.date)}"></label>
        <label class="field"><span data-party-label>Paid to</span><input name="party" data-mic list="dlParty" value="${esc(r.party || '')}" placeholder="Person or company"></label>
        ${memoMode ? `<label class="field" data-bf="memoNo"><span>Credit memo #</span><input name="memoNo" autocomplete="off" value="${esc(r.memoNo || '')}" placeholder="e.g. CM-1001"></label>` : ''}
        <div class="field inv-field" data-bf="inv"><span>Invoice #</span><div class="inv-list" data-inv>${(invList(r).length ? invList(r) : ['']).map((v, i) => invInput(v, i)).join('')}</div><button type="button" class="btn btn-sm inv-add" data-inv-add title="Add another invoice">＋ Another invoice</button></div>
        <label class="field" data-checkno><span>Check #</span><input name="checkNo" inputmode="numeric" value="${esc(r.checkNo || '')}" placeholder="${esc(nextCheck)}"></label>
        <label class="field" data-cardf><span>Bank / card</span><input name="cardBank" data-mic list="dlBank" value="${esc(r.cardBank || '')}" placeholder="e.g. Chase, Amex"></label>
        <label class="field" data-cardf><span>Last 4 digits</span><input name="cardLast4" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(r.cardLast4 || '')}" placeholder="1234"></label>
        <label class="field" data-bf="cat"><span>Category</span>${catSelect(r.cat || '')}</label>
        <label class="field" data-bf="memo"><span>Memo</span><input name="memo" data-mic value="${esc(r.memo || '')}" placeholder="What it was for"></label>
        ${contactFields(r)}
        ${cxForm(memoMode ? 'memo' : 'pay', r)}
      </div><datalist id="dlParty">${parties.map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
      <datalist id="dlBank">${[...new Set(D.pays.filter((p) => p.cardBank).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((p) => p.cardBank))].map((b) => `<option value="${esc(b)}">`).join('')}</datalist>
      <div data-att data-bf="att"></div>`;
    bfApply(body, memoMode ? 'memo' : 'pay');
    const st = { dir: r.dir, method: r.method, scope: r.scope, status: r.status };
    const paint = () => {
      $$('.seg[data-name]', body).forEach((sg) => $$('button', sg).forEach((b) => b.classList.toggle('on', b.dataset.v === st[sg.dataset.name])));
      body.querySelector('[data-party-label]').textContent = memoMode ? (st.dir === 'in' ? 'Credit from' : 'Credit to') : st.dir === 'in' ? 'Received from' : 'Paid to';
      body.querySelector('[data-checkno]').classList.toggle('hidden', memoMode || st.method !== 'check');
      $$('[data-cardf]', body).forEach((el) => el.classList.toggle('hidden', memoMode || st.method !== 'card'));
    };
    { // pick a bank you've used before -> its last 4 fill in; last 4 = digits only
      const bk = body.querySelector('[name=cardBank]'), l4 = body.querySelector('[name=cardLast4]');
      bk.addEventListener('change', () => { if (l4.value) return; const prev = D.pays.filter((p) => p.cardBank && p.cardBank.toLowerCase() === bk.value.trim().toLowerCase() && p.cardLast4).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]; if (prev) l4.value = prev.cardLast4; });
      l4.addEventListener('input', () => { l4.value = l4.value.replace(/\D/g, '').slice(0, 4); });
    }
    const att = attachBox(body.querySelector('[data-att]'), r.photos, memoMode ? 'Add the credit memo (picture or document)' : 'Add a picture or document (check, receipt, invoice…)');
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('.seg[data-name] button'); if (b) { st[b.closest('.seg').dataset.name] = b.dataset.v; paint(); return; }
      if (e.target.closest('[data-inv-add]')) { const box = body.querySelector('[data-inv]'), last = [...box.querySelectorAll('input')].pop(); if (last && !last.value.trim()) { last.focus(); return; } box.insertAdjacentHTML('beforeend', invInput('', box.children.length)); box.lastElementChild.querySelector('input').focus(); return; }
      const iv = e.target.closest('[data-inv-del]'); if (iv) { const box = body.querySelector('[data-inv]'); if (box.children.length > 1) iv.closest('.inv-row').remove(); else box.querySelector('input').value = ''; return; }
    });
    paint(); wireCat(body);
    const P = (n) => body.querySelector(`[name="${n}"]`);
    const say = sayBar(body, memoMode ? 'e.g. “Credit memo of 75 dollars from Acme for invoice 10452”' : 'e.g. “Paid 450 dollars by check 1043 to Acme for invoices 10452 and 10453” or “Received 60 cash from the neighbor”', (t) => {
      const x = Voice.parsePay(t, today());
      if (memoMode) { x.dir = /\b(issued|issue|gave|give)\b/i.test(t) ? 'out' : 'in'; x.checkNo = ''; x.method = ''; x.cardLast4 = ''; x.cardBank = ''; }
      st.dir = x.dir; if (x.method) st.method = x.method;
      if (x.invoices && x.invoices.length) { const box = body.querySelector('[data-inv]'), have = [...box.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean); box.innerHTML = [...new Set([...have, ...x.invoices])].map((v, i) => invInput(v, i)).join(''); } if (x.scope) st.scope = x.scope;
      if (x.amount) P('amount').value = x.amount; if (x.party) P('party').value = x.party; if (x.memo) P('memo').value = x.memo;
      if (x.checkNo) P('checkNo').value = x.checkNo; if (x.cardLast4) P('cardLast4').value = x.cardLast4; if (x.cardBank) P('cardBank').value = x.cardBank; if (x.date) P('date').value = x.date;
      const c = cats().find((k) => new RegExp(`\\b${k.replace(/[^\w ]/g, '')}\\b`, 'i').test(t)); if (c) P('cat').value = c;
      paint();
    });
    if (window.Voice) Voice.attach(body);
    if (listenNow && say) setTimeout(say, 250);
    const ok = await modal({ title: memoMode ? (rec ? 'Edit credit memo' : '📄 New credit memo') : rec ? 'Edit payment' : r.billId ? '💵 Pay a bill' : '💵 Log a payment', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' },
      { label: rec ? 'Save' : memoMode ? 'Save credit memo' : 'Save payment', cls: 'btn-primary', validate: (b) => { const a = b.querySelector('[name=amount]'); const n = num(a.value); if (n === null || n <= 0) { a.focus(); return false; } return true; } }] });
    if (!ok) { att.cleanup(); return null; }
    const attIds = await att.save(r.id); // a file still being prepared is included
    const f = (n) => body.querySelector(`[name="${n}"]`).value.trim();
    let chk = !memoMode && st.method === 'check' ? f('checkNo') : '';
    if (!memoMode && st.method === 'check' && !chk && st.dir === 'out' && !rec) chk = nextCheck;
    Object.assign(r, { dir: st.dir, method: st.method, scope: st.scope, amount: round2(num(f('amount'))), date: f('date') || today(), party: f('party'), checkNo: chk, cardBank: !memoMode && st.method === 'card' ? f('cardBank') : '', cardLast4: !memoMode && st.method === 'card' ? f('cardLast4').replace(/\D/g, '').slice(-4) : '',
      invoices: [...new Set($$('[data-inv] input', body).map((i) => i.value.trim().replace(/^#\s*/, '')).filter(Boolean))], memo: f('memo'), phone: f('phone').trim(), address: f('address').trim(), cx: cxRead(body, memoMode ? 'memo' : 'pay', r.cx), cat: f('cat') === '__new' ? '' : f('cat'), photos: attIds });
    if (memoMode) Object.assign(r, { type: 'memo', method: '', status: st.status || 'open', memoNo: f('memoNo') });
    keepScope(r.scope); upsert('pays', r);
    if (!rec) toast(memoMode ? `Credit memo ${money(r.amount)} saved` : `${st.dir === 'in' ? 'Received' : 'Paid'} ${money(r.amount)} logged`, 'ok');
    return r;
  }

  /* =====================================================
     VIEWS
     ===================================================== */
  // tMode / pMode: 'all' (together) | 'split' (business and personal side by side) | 'business' | 'personal'
  const ui = { tMode: 'all', pMode: 'all', showDone: false, pMethod: 'all', pDir: 'all', pRange: 'month', pq: '' };
  try { Object.assign(ui, JSON.parse(localStorage.getItem('ra.ui') || '{}')); } catch (_) { /* ignore */ }
  const saveUi = () => { try { localStorage.setItem('ra.ui', JSON.stringify(ui)); } catch (_) { /* ignore */ } };
  const seg = (name, cur, opts, cls = '') => `<div class="seg ${cls}" data-ui="${name}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${v === cur ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const MODES = [['all', '🔀 All together'], ['split', '◫ Separate'], ['business', '💼 Business'], ['personal', '🏠 Personal']];
  const scopesFor = (m) => (m === 'split' ? ['business', 'personal'] : m === 'business' || m === 'personal' ? [m] : [null]);
  const inScope = (sc) => (r) => !sc || (r.scope || 'business') === sc;
  const scopeHead = (sc, extra = '') => `<div class="split-head s-${sc}"><span>${SCOPES[sc][0]}</span> ${SCOPES[sc][1]}${extra}</div>`;
  const currentView = () => ($('.tab.active') || {}).dataset?.view || 'home';
  function show(v) {
    if (!$('#view-' + v)) v = 'home';
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
    $$('.view').forEach((s) => s.classList.toggle('active', s.id === 'view-' + v));
    try { sessionStorage.setItem('ra.view', v); } catch (_) { /* ignore */ }
    render(v); scrollTo(0, 0);
  }
  function render(v = currentView()) {
    if (!KEY) return;
    const keepY = scrollY;
    rollSpecials(); autoPurge(); holConfigure(); applyLayout(); paintPill(); paintUndo();
    if (v === 'home') renderHome(); else if (v === 'todo') renderTodos(); else if (v === 'cal') renderCal(); else if (v === 'pay') renderPays(); else if (v === 'memo') renderMemos(); else if (v === 'done') renderDone(); else if (v === 'notes') renderNotes(); else if (v === 'settings') renderSettings();
    Orb.mount($('#topOrb'), 50, mood());
    decorateCards();
    if ($('#rmbList')) paintRemember();
    if (Math.abs(scrollY - keepY) > 2) scrollTo(0, keepY);
  }
  const refresh = () => render();
  /* ---------- SIZABLE CARDS (drag the corner; double-click/tap twice to reset) — sizes are kept per device ---------- */
  const sizes = () => { try { return JSON.parse(localStorage.getItem('ra.sizes') || '{}') || {}; } catch (_) { return {}; } };
  const saveSizes = (o) => { try { localStorage.setItem('ra.sizes', JSON.stringify(o)); } catch (_) { /* ignore */ } };
  function decorateCards() {
    const view = $('main .view.active'); if (!view) return;
    const S = sizes(), L = layout(), wide = L.homeWide || ['hero'];
    $$('.card', view).forEach((c, i) => {
      if (c.parentElement.closest('.card')) return; // only outer cards
      const key = view.id + ':' + (c.id || i); c.dataset.sz = key;
      if (!c.querySelector(':scope > .sz-grip')) { const g = document.createElement('span'); g.className = 'sz-grip'; g.title = 'Drag to make taller or shorter · double-tap to reset'; g.setAttribute('aria-hidden', 'true'); c.appendChild(g); }
      if (S[key]) { c.style.height = S[key] + 'px'; c.classList.add('sized'); } else { c.style.height = ''; c.classList.remove('sized'); }
      const hk = view.id === 'view-home' ? (c.id === 'homeHero' ? 'hero' : (c.id || '').replace(/^home-/, '')) : '';
      if (hk && HOMEDEF[hk] && !c.querySelector(':scope > .w-btn')) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'w-btn'; b.dataset.wide = hk;
        b.title = wide.includes(hk) ? 'Make this half width' : 'Make this full width'; b.setAttribute('aria-label', b.title); b.textContent = wide.includes(hk) ? '⇥⇤' : '⇤⇥';
        c.appendChild(b);
      }
    });
  }
  let drag = null;
  document.addEventListener('pointerdown', (e) => {
    const g = e.target.closest && e.target.closest('.sz-grip'); if (!g) return;
    const c = g.parentElement; e.preventDefault(); g.setPointerCapture(e.pointerId);
    drag = { c, g, y: e.clientY, h: c.offsetHeight, id: e.pointerId };
    c.classList.add('sizing');
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const z = +(document.body.style.zoom || 1);
    const h = Math.max(90, Math.round(drag.h + (e.clientY - drag.y) / z));
    drag.c.style.height = h + 'px'; drag.c.classList.add('sized');
  });
  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { c } = drag; c.classList.remove('sizing');
    const moved = Math.abs(c.offsetHeight - drag.h) > 3; drag = null;
    const S = sizes();
    if (moved) { S[c.dataset.sz] = c.offsetHeight; saveSizes(S); }
    else { const now = Date.now(); if (c._lastTap && now - c._lastTap < 450) { delete S[c.dataset.sz]; saveSizes(S); c.style.height = ''; c.classList.remove('sized'); toast('Size reset', 'ok'); } c._lastTap = now; }
  };
  document.addEventListener('pointerup', endDrag); document.addEventListener('pointercancel', endDrag);
  function paintPill() { const c = counts(), n = c.overdue + c.today, p = $('#pillTodo'); p.textContent = n; p.classList.toggle('hot', c.overdue > 0); p.classList.toggle('hidden', !n); }


  /* ---------- EVENTS FROM YOUR GOOGLE CALENDARS ---------- */
  const gOn = () => !!(D.gcache && D.gcache.events && (D.cfg || {}).gcalOn);
  function gDays(from, to) { // every day each Google event covers between from..to
    if (!gOn()) return [];
    const show = new Set((D.cfg || {}).gShow || []), cals = D.gcache.cals || {}, out = [];
    D.gcache.events.forEach((e) => {
      if (!show.has(e.cal) || e.end < from || e.start > to) return;
      const c = cals[e.cal] || { color: '#4285f4', name: '' };
      for (let d = e.start < from ? from : e.start; d <= e.end && d <= to; d = addDays(d, 1)) out.push({ d, e, color: c.color, cal: c.name, first: d === e.start, last: d === e.end });
    });
    return out.sort((a, b) => a.d.localeCompare(b.d) || String(a.e.time || '00').localeCompare(String(b.e.time || '00')));
  }
  const gKey = (e) => e.cal + '|' + e.id;
  const gMade = (e) => D.todos.some((t) => t.gFrom === gKey(e));
  const gWhen = (e) => (e.time ? fmtTime(e.time) + (e.endTime && e.end === e.start ? '–' + fmtTime(e.endTime) : '') : 'All day') + (e.end > e.start ? ` · until ${fmtDate(e.end)}` : '');
  function gRow(x, withDate) {
    const e = x.e, made = gMade(e);
    return `<div class="mini gev"><i class="gdot" style="background:${esc(x.color)}" title="${esc(x.cal)}"></i><span class="t" title="${esc(x.cal)}">${esc(e.title)}<small class="muted"> · ${withDate ? esc(dayWord(x.d)) + ' · ' : ''}${esc(gWhen(e))}${e.loc ? ' · 📍 ' + esc(e.loc) : ''}</small></span>
      ${made ? '<em class="small">✓ reminder made</em>' : `<button type="button" class="btn btn-sm" data-g-make="${esc(gKey(e))}" title="Make it a reminder">＋ Reminder</button>`}${e.link ? `<a class="ic" href="${esc(e.link)}" target="_blank" rel="noopener" title="Open in Google Calendar" aria-label="Open in Google Calendar">↗</a>` : ''}</div>`;
  }
  function gMake(key) {
    const e = D.gcache && D.gcache.events.find((x) => gKey(x) === key); if (!e) return;
    todoDialog(null, { title: e.title, due: e.start, end: e.end > e.start ? e.end : '', time: e.end > e.start ? '' : e.time, notes: [e.desc, e.loc ? '📍 ' + e.loc : ''].filter(Boolean).join('\n'), scope: 'personal', gFrom: key });
  }

  /* ---------- TAP THE BALL: what have you forgotten? ---------- */
  function rememberLists() {
    const open = D.todos.filter((r) => !r.done), td = today();
    const forgot = sortTodos(open.filter((r) => bucket(r) === 'overdue'));
    const now = sortTodos(open.filter((r) => bucket(r) === 'today'));
    const soon = sortTodos(open.filter((r) => { if (!r.due || r.due <= td) return false; const n = daysBetween(td, r.due); return n <= Math.max(2, +r.lead || 0) || (r.bill && n <= 7); }));
    const ev = eventsSoon(7), gtoday = gDays(td, td);
    return { forgot, now, soon, ev, gtoday };
  }
  function paintRemember() {
    const box = $('#rmbList'); if (!box) return;
    const { forgot, now, soon, ev, gtoday } = rememberLists(), any = forgot.length || now.length;
    const orbHost = $('#rmbOrb'); if (orbHost) Orb.mount(orbHost, 140, forgot.length ? 'hot' : now.length ? 'busy' : 'calm');
    $('#rmbSay').innerHTML = forgot.length ? `🔴 <b>The smoke has turned red.</b> You’ve forgotten ${forgot.length} thing${forgot.length === 1 ? '' : 's'}:`
      : now.length ? `🔮 Nothing forgotten — but ${now.length} thing${now.length === 1 ? ' is' : 's are'} for today:` : '✨ <b>The smoke is clear.</b> You haven’t forgotten anything.';
    const sec = (title, L) => L.length ? `<div class="group"><h4>${title} <i class="pill">${L.length}</i></h4>${L.map((r) => todoRow(r, true)).join('')}</div>` : '';
    box.innerHTML = sec('🔴 Forgotten', forgot) + sec('🔮 Today', now)
      + (gtoday.length ? `<div class="group"><h4>📅 Today in Google Calendar <i class="pill">${gtoday.length}</i></h4>${gtoday.map((x) => gRow(x)).join('')}</div>` : '')
      + sec('⏳ Coming soon', soon)
      + (ev.length ? `<div class="group"><h4>🎉 This week</h4>${ev.map((e) => { const n = daysBetween(today(), e.d); return `<div class="mini ev"><span class="ev-i">${e.icon}</span><span class="t">${esc(e.name)}</span><em>${n === 0 ? '<b>Today!</b>' : n === 1 ? 'Tomorrow' : `in ${n} days`}</em></div>`; }).join('')}</div>` : '')
      + (!any && !soon.length && !ev.length ? (() => { const nx = sortTodos(D.todos.filter((r) => !r.done && r.due))[0]; return nx ? `<p class="muted">Next up: <b>${esc(showTitle(nx))}</b> — ${esc(fmtDue(nx))}</p>` : '<p class="muted">Add a reminder and the ball will keep it for you.</p>'; })() : '');
  }
  function rememberDialog() {
    const body = document.createElement('div');
    body.innerHTML = `<div class="rmb-top"><div id="rmbOrb" class="rmb-orb-host"></div><p id="rmbSay"></p></div><div id="rmbList"></div>`;
    modal({ title: '🔮 What does the ball remember?', body, buttons: [{ label: 'Open To do', value: 'todo', cls: '' }, { label: 'Close', value: null, cls: 'btn-primary' }] })
      .then((v) => { if (v === 'todo') show(layout().hidden.includes('todo') ? 'home' : 'todo'); });
    paintRemember();
  }

  /* ---------- LAYOUT (your own tab order, Home sections, colors) ---------- */
  const TABDEF = { todo: ['✅', 'To do'], done: ['☑️', 'Done'], cal: ['📅', 'Calendar'], pay: ['💵', 'Payments'], memo: ['📄', 'Credit memos'], notes: ['📝', 'Notes'], settings: ['⚙️', 'Settings'] };
  const HOMEDEF = { hero: ['🔮', 'Glass ball & summary', 'full'], mini: ['📅', 'Mini calendar', 'half'], due: ['✅', 'Coming up', 'half'], pays: ['💵', 'Recent payments', 'half'], month: ['📊', 'This month’s money', 'half'], events: ['🎉', 'Holidays & birthdays', 'half'], notes: ['📝', 'Notes (pinned)', 'half'] };
  const ACCENTS = {
    crimson: ['Crimson', '#7d1420', '#9b1c1c', '#c2413b', '#ff7a6b', '#2a0d12', '#4a121a'],
    plum: ['Plum', '#5b1a4a', '#7a2463', '#a8408c', '#e58ccc', '#230b1d', '#3d1233'],
    sapphire: ['Sapphire', '#1d3f8a', '#2552b0', '#3a7bd5', '#8db8ff', '#0d1a33', '#18306a'],
    emerald: ['Emerald', '#14584a', '#1d7a66', '#2a9d82', '#6fe0c2', '#0a2420', '#13443a'],
    amber: ['Amber', '#8a4b00', '#a86000', '#d4891f', '#ffc46b', '#2a1a05', '#4d300a'],
    slate: ['Slate', '#2f3a4a', '#445266', '#64748b', '#aebbd0', '#11161d', '#252e3b']
  };
  const DEF_LAYOUT = { tabs: ['todo', 'done', 'cal', 'pay', 'memo', 'notes', 'settings'], hidden: [], home: ['hero', 'mini', 'due', 'events', 'pays', 'month'], homeHidden: ['month'], accent: 'crimson', ball: 'm', week: 0, homeWide: ['hero'] };
  function layout() {
    const L = { ...DEF_LAYOUT, ...((D.cfg && D.cfg.layout) || {}) };
    const fill = (arr, def) => [...(arr || []).filter((k) => def[k]), ...Object.keys(def).filter((k) => !(arr || []).includes(k))];
    if (L.tabs && !L.tabs.includes('done')) { const i = L.tabs.indexOf('todo'); L.tabs = [...L.tabs]; L.tabs.splice(i < 0 ? 0 : i + 1, 0, 'done'); }
    if (L.tabs && !L.tabs.includes('notes')) { const i = L.tabs.indexOf('memo') >= 0 ? L.tabs.indexOf('memo') : L.tabs.indexOf('pay'); L.tabs = [...L.tabs]; L.tabs.splice(i < 0 ? L.tabs.length : i + 1, 0, 'notes'); }
    if (L.tabs && !L.tabs.includes('memo')) { const i = L.tabs.indexOf('pay'); L.tabs = [...L.tabs]; L.tabs.splice(i < 0 ? L.tabs.length : i + 1, 0, 'memo'); }
    L.tabs = fill(L.tabs, TABDEF); L.home = fill(L.home, HOMEDEF);
    L.hidden = (L.hidden || []).filter((k) => k !== 'settings'); L.homeHidden = L.homeHidden || [];
    return L;
  }
  function setLayout(patch) { setCfg({ layout: { ...layout(), ...patch } }); applyLayout(); render(); }
  function applyLayout() {
    const L = layout(), nav = $('.tabs');
    nav.appendChild($('.tab[data-view="home"]'));
    L.tabs.forEach((t) => { const el = $(`.tab[data-view="${t}"]`); if (!el) return; nav.appendChild(el); el.classList.toggle('hidden', L.hidden.includes(t)); });
    const A = ACCENTS[L.accent] || ACCENTS.crimson, st = document.documentElement.style;
    [['--ink-l', A[1]], ['--ink2-l', A[2]], ['--accent-l', A[3]], ['--accent-d', A[4]], ['--ink-d', A[3]], ['--bar1', A[5]], ['--bar2', A[6]]].forEach(([k, v]) => st.setProperty(k, v));
    const meta = $('meta[name="theme-color"]'); if (meta) meta.content = A[5];
    if (KEY && L.hidden.includes(currentView())) show('home');
  }
  const ballSize = () => { const b = layout().ball, phone = innerWidth < 640; return b === 's' ? (phone ? 140 : 160) : b === 'l' ? (phone ? 250 : 300) : (phone ? 190 : 230); };

  /* ---------- HOME ---------- */
  function renderHome() {
    const box = $('#view-home'), L = layout(), c = counts(), m = mood(), mp = monthPays();
    const wide = L.homeWide || ['hero'];
    const order = L.home.filter((k) => !L.homeHidden.includes(k)), sig = order.join(',') + '|' + L.ball + '|' + wide.join(',');
    if (box.dataset.sig !== sig) {
      // build the sections in your order; two half-width sections in a row sit side by side
      let html = '', pend = [];
      const flush = () => { if (!pend.length) return; html += pend.length === 2 ? `<div class="grid-2">${pend.join('')}</div>` : pend[0]; pend = []; };
      order.forEach((k) => {
        const el = k === 'hero' ? `<div class="card hero" id="homeHero"><div class="ball-wrap"><div class="ball" data-shake title="Tap the ball to see what you’ve forgotten" role="button" tabindex="0" aria-label="Tap the ball to see what you’ve forgotten"></div></div><div><h2>Remember-All</h2><p class="status"></p><div class="chips"></div>
          <div class="quick"><button type="button" class="btn btn-primary" data-new-todo>＋ Reminder</button><button type="button" class="btn" data-new-pay="out">⬆ I paid…</button><button type="button" class="btn" data-new-pay="in">⬇ I received…</button>${window.Voice && Voice.supported ? '<button type="button" class="btn" data-say-todo>🎤 Say a reminder</button><button type="button" class="btn" data-say-pay>🎤 Say a payment</button>' : ''}</div></div></div>`
          : `<div class="card" id="home-${k}"></div>`;
        if (wide.includes(k)) { flush(); html += el; } else { pend.push(el); if (pend.length === 2) flush(); }
      });
      flush();
      box.innerHTML = html || '<div class="empty">Everything on Home is hidden. Settings → 🎨 Customize → Home screen to bring sections back.</div>';
      box.dataset.sig = sig;
    }
    const hero = $('#homeHero');
    if (hero) {
      Orb.mount($('.ball', hero), ballSize(), m);
      hero.classList.toggle('hot', m === 'hot');
      $('.status', hero).textContent = c.overdue ? `${c.overdue} overdue — the smoke has turned fiery. Something’s been forgotten!`
        : c.today ? `${c.today} thing${c.today === 1 ? '' : 's'} to remember today.` : c.week ? `Nothing due today. ${c.week} coming up this week.` : 'All clear — nothing forgotten.';
      $('.chips', hero).innerHTML = `<span class="chip ${c.overdue ? 'red' : ''}">${c.overdue} overdue</span><span class="chip">${c.today} today</span><span class="chip">${c.week} this week</span>
        <span class="chip paid">Paid this month ${money(sum(mp.filter((p) => p.dir !== 'in')))}</span><span class="chip got">Received ${money(sum(mp.filter((p) => p.dir === 'in')))}</span>`;
    }
    if ($('#home-mini')) $('#home-mini').innerHTML = miniCal();
    if ($('#home-due')) {
      const tScopes = scopesFor(ui.tMode), many = tScopes.length > 1;
      const dueList = (sc) => {
        const C = showCfg(), td = today();
        const keep = (r) => C.dueWhat === 'all' ? true : C.dueWhat === 'dated' ? !!r.due : C.dueWhat === 'urgent' ? ['overdue', 'today'].includes(bucket(r))
          : !!r.due && (bucket(r) === 'overdue' || r.due <= addDays(td, C.dueWhat === 'month' ? 30 : 7));
        const open = sortTodos(D.todos.filter((r) => !r.done).filter(inScope(sc)).filter(keep));
        return (sc ? scopeHead(sc, ` <i class="pill">${open.length}</i>`) : '') + (open.length ? limited('due-' + (sc || 'all'), open, C.due, miniRow) : '<p class="muted small">Nothing to remember — the smoke is calm. ✨</p>');
      };
      const gd = +showCfg().gDays, gl = gd ? gDays(today(), addDays(today(), gd - 1)).filter((x) => x.first || x.d === today()) : [];
      $('#home-due').innerHTML = `<div class="card-head"><h3>✅ Coming up</h3>${L.hidden.includes('todo') ? '' : '<button type="button" class="linklike small" data-go="todo">See all</button>'}</div>${tScopes.map(dueList).join('')}
        ${gl.length ? `<div class="split-head g-head">📅 Google Calendar <span class="muted small">${gd === 1 ? 'today' : 'next ' + gd + ' days'}</span></div>${limited('gdue', gl, showCfg().due, (x) => gRow(x, true))}` : ''}`;
    }
    if ($('#home-pays')) {
      const pScopes = scopesFor(ui.pMode), pmany = pScopes.length > 1;
      const payList = (sc) => {
        const Lp = realPays().filter(inScope(sc)).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0)), recent = Lp;
        const mo = mp.filter(inScope(sc));
        return (sc ? scopeHead(sc, ` <span class="muted small">this month −${money(sum(mo.filter((p) => p.dir !== 'in')))} · +${money(sum(mo.filter((p) => p.dir === 'in')))}</span>`) : '')
          + (recent.length ? limited('pays-' + (sc || 'all'), recent, showCfg().pays, (p) => `<div class="mini"><span>${(METHODS[p.method] || METHODS.other)[0]}</span><span class="t" data-pedit="${esc(p.id)}">${p.dir === 'in' ? 'From' : 'To'} ${esc(p.party || '—')}</span><em>${esc(fmtDate(p.date))}</em>${photoThumb(p, 'ph-mini sm')}<b class="${p.dir === 'in' ? 'pos' : 'neg'}">${p.dir === 'in' ? '+' : '−'}${money(p.amount)}</b></div>`)
            : '<p class="muted small">No payments yet.</p>');
      };
      $('#home-pays').innerHTML = `<div class="card-head"><h3>💵 Recent payments</h3>${L.hidden.includes('pay') ? '' : '<button type="button" class="linklike small" data-go="pay">See all</button>'}</div>${pScopes.map(payList).join('')}`;
    }
    if ($('#home-notes')) $('#home-notes').innerHTML = homeNotes();
    if ($('#home-events')) {
      const C = showCfg(), evAll = eventsSoon(+C.evDays || 60);
      $('#home-events').innerHTML = `<div class="card-head"><h3>🎉 Holidays & birthdays</h3><button type="button" class="linklike small" data-new-bday="birthday">＋ Birthday</button></div>
        ${evAll.length ? limited('events', evAll, C.events, (e) => { const n = daysBetween(today(), e.d); return `<div class="mini ev"><span class="ev-i">${e.icon}</span><span class="t"${e.id ? ` data-edit="${esc(e.id)}"` : ''}>${esc(e.name)}${e.note ? `<small class="muted"> · ${esc(e.note)}</small>` : ''}</span><em>${n === 0 ? '<b>Today!</b>' : n === 1 ? 'Tomorrow' : `in ${n} days`}</em>${e.hol ? `<button type="button" class="ic" data-hol-remind="${e.hol}|${e.d}" title="Add a reminder for this" aria-label="Add a reminder">🔔</button>` : ''}</div>`; })
          : `<p class="muted small">Nothing in the next ${+C.evDays || 60} days.</p>`}`;
    }
    if ($('#home-month')) {
      const row = (sc) => { const x = mp.filter(inScope(sc)), o = sum(x.filter((p) => p.dir !== 'in')), i = sum(x.filter((p) => p.dir === 'in'));
        return `<div class="mrow"><span>${sc ? SCOPES[sc].join(' ') : 'All'}</span><b class="${o ? 'neg' : 'muted'}">${o ? '−' : ''}${money(o)}</b><b class="${i ? 'pos' : 'muted'}">${i ? '+' : ''}${money(i)}</b><b>${money(round2(i - o))}</b></div>`; };
      $('#home-month').innerHTML = `<div class="card-head"><h3>📊 ${new Date().toLocaleDateString(undefined, { month: 'long' })} money</h3><span class="muted small">paid · received · net</span></div>${row('business')}${row('personal')}${row(null)}`;
    }
  }
  // how many items each list shows (0 = all) — Settings → 📋 What lists show
  const SHOWDEF = { tts: true, ttsRate: '1', tap: 'view', due: 0, dueWhat: 'all', mini: 0, pays: 6, events: 0, evDays: 60, bills: 0, thumbs: true, gDays: 7 };
  const showCfg = () => ({ ...SHOWDEF, ...((layout().show) || {}) });
  /** cut a list to n items with a "+N more" button that shows the rest (and "Show fewer" to fold it back) */
  function limited(key, arr, n, render) {
    const open = (ui.expand || {})[key];
    if (!n || arr.length <= n) return arr.map(render).join('');
    if (open) return arr.map(render).join('') + `<button type="button" class="linklike small more-btn" data-collapse="${key}">Show fewer</button>`;
    return arr.slice(0, n).map(render).join('') + `<button type="button" class="linklike small more-btn" data-expand="${key}">+${arr.length - n} more — show all</button>`;
  }
  const photoThumb = (p, cls = 'ph-mini') => {
    const all = p.photos || [], ids = all.filter((x) => D.photos[x] && !D.photos[x].file), nf = all.filter((x) => D.photos[x] && D.photos[x].file);
    const fileBtn = nf.length ? `<button type="button" class="ic att-ic" data-photos="${esc(p.id)}" title="${esc(nf.map((x) => D.photos[x].name).join(', '))}" aria-label="Open attached documents">${nf.length === 1 ? fileIcon(D.photos[nf[0]].name) + ' <span class="att-n">' + esc(D.photos[nf[0]].name.length > 22 ? D.photos[nf[0]].name.slice(0, 20) + '…' : D.photos[nf[0]].name) + '</span>' : '📎 <span class="att-n">' + nf.length + ' files</span>'}</button>` : '';
    if (!ids.length || !showCfg().thumbs) return fileBtn || (all.length ? `<button type="button" class="ic" data-photos="${esc(p.id)}" title="See attachments" aria-label="See attachments">📎</button>` : '');
    return fileBtn +  `<button type="button" class="${cls}" data-photos="${esc(p.id)}" title="See photo${ids.length > 1 ? 's' : ''}" aria-label="See photo of this payment"><img src="${D.photos[ids[0]].data}" alt="" loading="lazy">${ids.length > 1 ? `<i>${ids.length}</i>` : ''}</button>`;
  };
  const miniRow = (r) => `<div class="mini b-${bucket(r)}"><button type="button" class="check${r.bill ? ' bill' : ''}" data-done="${esc(r.id)}" aria-label="${r.bill ? 'Pay this bill' : 'Mark done'}" title="${r.bill ? 'Pay' : 'Done'}">${r.bill ? '$' : ''}</button><span class="t" data-edit="${esc(r.id)}">${r.star ? '⭐ ' : ''}${esc(showTitle(r))}</span><em>${esc(fmtDue(r) || 'Anytime')}</em></div>`;
  // weekday names starting on Sunday (0) or Monday (1)
  const dowNames = (ws, len = 'short') => [...Array(7)].map((_, i) => new Date(2026, 10, 29 + ws + i).toLocaleDateString(undefined, { weekday: len }));
  const gridStartOf = (month, ws) => { const f = new Date(month + '-01T12:00:00'); return addDays(month + '-01', -((f.getDay() - ws + 7) % 7)); };
  function miniCal() {
    const td = today(), L = layout(), month = ui.miniMonth || td.slice(0, 7), sel = ui.miniSel || td;
    const start = gridStartOf(month, L.week), dim = new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate();
    const rows = Math.ceil((daysBetween(start, month + '-01') + dim) / 7), end = addDays(start, rows * 7 - 1);
    const by = {}; D.todos.filter((r) => !r.done).forEach((r) => occurrences(r, start, end).forEach((o) => (by[o.d] ||= []).push(r)));
    const hol = {}; holsBetween(start, end).forEach((h) => { (hol[h.d] ||= []).push(h); });
    const gb = {}; gDays(start, end).forEach((x) => (gb[x.d] ||= []).push(x));
    let cells = '';
    for (let i = 0; i < rows * 7; i++) {
      const d = addDays(start, i), it = by[d] || [];
      const late = it.some((r) => bucket(r) === 'overdue');
      cells += `<button type="button" class="mday${d.slice(0, 7) !== month ? ' other' : ''}${d === td ? ' today' : ''}${d === sel ? ' sel' : ''}${late && d < td ? ' late' : ''}" data-mini-day="${d}" aria-label="${esc(fmtDate(d, true))}${it.length ? ', ' + it.length + ' reminders' : ''}"><span>${+d.slice(8)}</span><i>${hol[d] ? '<b class="h"></b>' : ''}${(gb[d] || []).slice(0, 1).map((x) => `<b style="background:${esc(x.color)}"></b>`).join('')}${it.slice(0, (hol[d] ? 1 : 0) + ((gb[d] || []).length ? 1 : 0) ? 1 : 3).map((r) => `<b class="${r.special ? 'h' : r.scope === 'personal' ? 'p' : 'b'}"></b>`).join('')}</i></button>`;
    }
    const items = by[sel] || [];
    return `<div class="card-head"><h3>📅 ${new Date(month + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
        <span class="set-row"><button type="button" class="btn btn-sm" data-mini-nav="prev" aria-label="Previous month">‹</button><button type="button" class="btn btn-sm" data-mini-nav="today">Today</button><button type="button" class="btn btn-sm" data-mini-nav="next" aria-label="Next month">›</button></span></div>
      <div class="mgrid">${dowNames(L.week, 'narrow').map((w) => `<span class="mdow">${esc(w)}</span>`).join('')}${cells}</div>
      <div class="mini-day"><div class="card-head"><b>${esc(dayWord(sel))}${dayWord(sel) === fmtDate(sel) ? '' : ' · ' + esc(fmtDate(sel))}</b>
        <span class="set-row"><button type="button" class="linklike small" data-mini-add>＋ Reminder</button>${L.hidden.includes('cal') ? '' : ' <button type="button" class="linklike small" data-mini-open>Open calendar</button>'}</span></div>
        ${(hol[sel] || []).map((h) => `<div class="mini ev"><span class="ev-i">${h.icon}</span><span class="t">${esc(holName(h))}</span><button type="button" class="ic" data-hol-remind="${h.k}|${h.d}" title="Add a reminder for this" aria-label="Add a reminder">🔔</button></div>`).join('')}
        ${(gb[sel] || []).map((x) => gRow(x)).join('')}
        ${items.length ? limited('mini-' + sel, items, showCfg().mini, miniRow) : (hol[sel] || gb[sel] ? '' : '<p class="muted small">Nothing on this day.</p>')}</div>`;
  }

  /* ---------- TO DO ---------- */
  const GROUPS = { overdue: '🔴 Overdue — don’t forget!', today: '🔮 Today & happening now', week: '📆 Next 7 days', later: '🗓️ Later', nodate: '📝 Anytime', done: '✅ Done' };
  function todoRow(r, showScope) {
    const sc = SCOPES[r.scope] || SCOPES.business, range = endOf(r) !== r.due, steps = r.steps || [];
    const meta = [r.due ? `${range ? '🗓️' : '📅'} ${esc(fmtDue(r))}` : '', r.repeat && r.repeat !== 'none' && !r.special ? `🔁 ${esc(REPEATS[r.repeat].replace('Every ', ''))}` : '',
      r.bill ? `💵 ${r.bill.amount ? money(r.bill.amount) : 'bill'}${r.bill.party ? ' to ' + esc(r.bill.party) : ''}` : '', r.lead ? `🔔 ${esc(LEADS.find((x) => x[0] === +r.lead)?.[1] || r.lead + ' days before')}` : '',
      r.cat ? `🏷️ ${esc(r.cat)}` : '', cxRow('todo', r), steps.length ? `☑️ ${steps.filter((x) => x.done).length}/${steps.length}` : '', showScope ? `${sc[0]} ${sc[1]}` : ''].filter(Boolean).join(' · ');
    return `<div class="row b-${bucket(r)}${r.done ? ' done' : ''}${r.star ? ' starred' : ''}">
      <button type="button" class="check${r.bill && !r.done ? ' bill' : ''}" data-done="${esc(r.id)}" aria-label="${r.done ? 'Mark not done' : r.bill ? 'Pay this bill' : 'Mark done'}" title="${r.bill && !r.done ? 'Pay this bill' : r.done ? 'Mark not done' : 'Done'}">${r.done ? '✓' : r.bill ? '$' : ''}</button>
      <div class="main"><b data-edit="${esc(r.id)}">${esc(showTitle(r))}</b><span class="meta" data-edit="${esc(r.id)}">${meta}</span>${r.notes ? `<span class="notes" data-edit="${esc(r.id)}">${esc(r.notes)}</span>` : ''}
        ${steps.length && !r.done ? `<span class="steps">${steps.map((x, i) => `<label class="step${x.done ? ' ok' : ''}"><input type="checkbox" data-step="${esc(r.id)}|${i}" ${x.done ? 'checked' : ''}> ${esc(x.t)}</label>`).join('')}</span>` : ''}</div>
      <span class="row-btns"><button type="button" class="ic star${r.star ? ' on' : ''}" data-star="${esc(r.id)}" title="${r.star ? 'Not important' : 'Important'}" aria-label="Important">${r.star ? '★' : '☆'}</button>
      ${!r.done && !r.special ? `<button type="button" class="ic" data-snooze="${esc(r.id)}" title="Snooze" aria-label="Snooze">⏰</button>` : ''}
      <button type="button" class="ic x" data-del="${esc(r.id)}" title="Delete" aria-label="Delete">✕</button></span>${rowExtras(r)}</div>`;
  }
  function todoColumn(sc) {
    let L = D.todos.filter(inScope(sc)).filter((r) => !r.done);
    const doneL = D.todos.filter(inScope(sc)).filter((r) => r.done).sort((a, b) => (b.doneAt || b.updatedAt || 0) - (a.doneAt || a.updatedAt || 0));
    sortTodos(L);
    const by = {}; L.forEach((r) => (by[bucket(r)] ||= []).push(r));
    const c = counts(D.todos.filter(inScope(sc)));
    const head = sc && ui.tMode === 'split' ? scopeHead(sc, ` <span class="muted small">${c.open} open${c.overdue ? ` · <b class="neg">${c.overdue} overdue</b>` : ''}</span>`) : '';
    const doneBox = doneL.length ? `<button type="button" class="done-link" data-go="done">☑️ ${doneL.length} finished — see the <b>Done</b> tab →</button>` : '';
    const doneBoxOld = doneL.length ? `<details class="group g-done done-box" data-done-box ${ui.doneOpen === false ? '' : 'open'}><summary><h4>✅ Completed <i class="pill">${doneL.length}</i></h4></summary>
      <p class="muted small">Tick ○ again to bring one back. “Clear completed” moves them to Recently deleted.</p>${limited('done-' + (sc || 'all'), doneL, 15, (r) => todoRow(r, !sc))}</details>` : '';
    return `<div class="col">${head}${L.length ? Object.keys(GROUPS).filter((g) => g !== 'done' && by[g]).map((g) => `<div class="group g-${g}"><h4>${GROUPS[g]} <i class="pill">${by[g].length}</i></h4>${by[g].map((r) => todoRow(r, !sc)).join('')}</div>`).join('')
      : `<div class="empty">✨ Nothing to remember${sc ? ' here' : ''}.</div>`}${doneBox}</div>`;
  }
  function renderTodos() {
    const box = $('#view-todo'), keep = keepFocus(box);
    const sc0 = ui.tMode === 'business' || ui.tMode === 'personal' ? ui.tMode : lastScope();
    const doneN = D.todos.filter((r) => r.done).filter(inScope(ui.tMode === 'business' || ui.tMode === 'personal' ? ui.tMode : null)).length;
    const scopes = scopesFor(ui.tMode);
    box.innerHTML = `<div class="card" id="todoMain"><div class="tools">
        <form class="addrow" id="quickAdd" autocomplete="off">
          <input name="q" data-mic placeholder="Remember to… (press Enter)" aria-label="New reminder">
          <label class="mini-date"><span>From</span><input type="date" name="d" aria-label="Date or first day"></label>
          <label class="mini-date"><span>Until</span><input type="date" name="e" aria-label="Last day (optional)"></label>
          <select name="s" aria-label="Business or personal">${opt(SCOPES, sc0)}</select>
          <button class="btn btn-primary" type="submit">＋ Add</button><button class="btn" type="button" data-more title="Add with time, repeat and notes">More…</button></form>
        <div class="filters">${seg('tMode', ui.tMode, MODES, 'modes')}
          ${D.trash.length ? `<button type="button" class="linklike small" data-go-trash>🗑 Recently deleted (${D.trash.length})</button>` : ''}</div></div>
      <div class="${scopes.length > 1 ? 'split' : ''}">${scopes.map(todoColumn).join('')}</div></div>`;
    const form = $('#quickAdd');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      let q = form.q.value.trim(); if (!q) { form.q.focus(); return; }
      let d = form.d.value || '', en = form.e.value || '', tm = '', rep = 'none', scopeQ = form.s.value;
      if (window.Voice && !d) { const x = Voice.parseTodo(q, today()); if (x.title && (x.due || x.repeat !== 'none')) { q = x.title; d = x.due; en = x.end; tm = x.time; rep = x.repeat; if (x.scope) scopeQ = x.scope; } }
      if (en && !d) { toast('Pick the “From” day too.', 'err'); form.d.focus(); return; }
      if (en && en < d) { toast('“Until” is before “From”.', 'err'); form.e.focus(); return; }
      keepScope(scopeQ);
      upsert('todos', { id: uid(), title: q, notes: '', due: d, end: en > d ? en : '', time: tm, scope: scopeQ, repeat: rep, done: false, createdAt: Date.now() });
      setTimeout(() => { const i = $('#quickAdd input[name=q]'); if (i) i.focus(); }, 20);
    });
    if (window.Voice) Voice.attach(box);
    $('[data-more]', box).onclick = () => todoDialog(null, { title: form.q.value.trim(), due: form.d.value || '', end: form.e.value || '', scope: form.s.value });
    restoreFocus(box, keep);
  }

  /* ---------- PAYMENTS ---------- */
  function inRange(iso, range) {
    const td = today(), R = range || ui.pRange;
    if (R === 'month') return iso.slice(0, 7) === td.slice(0, 7);
    if (R === 'last') { const d = new Date(td + 'T12:00:00'); d.setDate(1); d.setMonth(d.getMonth() - 1); return iso.slice(0, 7) === toISO(d).slice(0, 7); }
    if (R === 'year') return iso.slice(0, 4) === td.slice(0, 4);
    if (R === 'lastyear') return iso.slice(0, 4) === String(+td.slice(0, 4) - 1);
    return true;
  }
  function filteredPays(sc) {
    const q = ui.pq.trim().toLowerCase();
    return realPays().filter(inScope(sc)).filter((p) => (ui.pMethod === 'all' || p.method === ui.pMethod) && (ui.pDir === 'all' || p.dir === ui.pDir) && inRange(p.date || '')
      && (!ui.pCat || ui.pCat === 'all' || (ui.pCat === '-' ? !p.cat : p.cat === ui.pCat))
      && (!q || [p.party, p.memo, p.checkNo, p.amount, p.cat, p.cardBank, p.cardLast4, p.phone, p.address, cxText(p), ...invList(p)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
  }
  const rowExtras = (r, more = '') => { const h = ((r.photos || []).length ? photoThumb(r) : '') + more + contactBtns(r); return h ? `<div class="row-att">${h}</div>` : ''; };
  function memoRow(p, showScope) {
    const sc = SCOPES[p.scope] || SCOPES.business, ph = (p.photos || []).length, open = p.status !== 'applied';
    return `<div class="row memo ${p.dir === 'in' ? 'in' : 'out'}"><span class="pm" title="Credit memo">📄</span>
      <div class="main" data-pedit="${esc(p.id)}"><b>${p.dir === 'in' ? 'Credit from' : 'Credit to'} ${esc(p.party || '—')}</b><span class="meta">Credit memo${p.memoNo ? ' #' + esc(p.memoNo) : ''}${invTxt(p) ? ' · ' + esc(invTxt(p)) : ''} · ${esc(fmtDate(p.date, true))}${cxRow('memo', p) ? ' · ' + cxRow('memo', p) : ''}${p.memo ? ' · ' + esc(p.memo) : ''}${p.cat ? ` · 🏷️ ${esc(p.cat)}` : ''}${showScope ? ` · ${sc[0]} ${sc[1]}` : ''}</span></div>
      <button type="button" class="mstat ${open ? 'open' : 'applied'}" data-mstat="${esc(p.id)}" title="Tap to mark ${open ? 'applied / used' : 'open'}">${open ? '○ Open' : '✓ Applied'}</button>
      <b class="amt">${money(p.amount)}</b>
      <button type="button" class="ic x" data-pdel="${esc(p.id)}" title="Delete" aria-label="Delete">✕</button>${rowExtras(p, noteLinkBtn(p))}</div>`;
  }
  function payRow(p, showScope) {
    if (isMemo(p)) return memoRow(p, showScope);
    const m = METHODS[p.method] || METHODS.other, sc = SCOPES[p.scope] || SCOPES.business, ph = (p.photos || []).length;
    return `<div class="row ${p.dir === 'in' ? 'in' : 'out'}"><span class="pm" title="${m[1]}">${m[0]}</span>
      <div class="main" data-pedit="${esc(p.id)}"><b>${p.dir === 'in' ? 'From' : 'To'} ${esc(p.party || '—')}</b><span class="meta">${m[1]}${p.method === 'check' && p.checkNo ? ' #' + esc(p.checkNo) : ''}${cardTxt(p) ? ' ' + esc(cardTxt(p)) : ''}${invTxt(p) ? ' · ' + esc(invTxt(p)) : ''} · ${esc(fmtDate(p.date, true))}${cxRow('pay', p) ? ' · ' + cxRow('pay', p) : ''}${p.memo ? ' · ' + esc(p.memo) : ''}${p.cat ? ` · 🏷️ ${esc(p.cat)}` : ''}${showScope ? ` · ${sc[0]} ${sc[1]}` : ''}</span></div>
      <b class="amt">${p.dir === 'in' ? '+' : '−'}${money(p.amount)}</b>
      <button type="button" class="ic x" data-pdel="${esc(p.id)}" title="Delete" aria-label="Delete">✕</button>${rowExtras(p, noteLinkBtn(p))}</div>`;
  }
  function payColumn(sc, split) {
    const L = filteredPays(sc), out = L.filter((p) => p.dir !== 'in'), inn = L.filter((p) => p.dir === 'in');
    const by = (arr, m) => sum(arr.filter((p) => p.method === m));
    const splitTx = (arr) => `🧾 ${money(by(arr, 'check'))} · 💵 ${money(by(arr, 'cash'))}${by(arr, 'card') ? ` · 💳 ${money(by(arr, 'card'))}` : ''}${by(arr, 'other') ? ` · 🔸 ${money(by(arr, 'other'))}` : ''}`;
    const months = {}; L.forEach((p) => (months[(p.date || '').slice(0, 7)] ||= []).push(p));
    const byCat = {}; out.forEach((p) => { const k = p.cat || 'No category'; byCat[k] = round2((byCat[k] || 0) + (+p.amount || 0)); });
    const catLine = Object.keys(byCat).length > 1 || (Object.keys(byCat)[0] && Object.keys(byCat)[0] !== 'No category')
      ? `<div class="catline"><span class="muted small">Paid by category:</span> ${Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<button type="button" class="cat-chip" data-cat-pick="${esc(k === 'No category' ? '-' : k)}">${esc(k)} <b>${money(v)}</b></button>`).join('')}</div>` : '';
    return `<div class="col">${split ? scopeHead(sc) : ''}
      <div class="totals${split ? ' narrow' : ''}">
        <div class="tot out"><span>Paid</span><b>${money(sum(out))}</b><em>${splitTx(out)}</em></div>
        <div class="tot in"><span>Received</span><b>${money(sum(inn))}</b><em>${splitTx(inn)}</em></div>
        <div class="tot"><span>Net</span><b>${money(round2(sum(inn) - sum(out)))}</b><em>${L.length} payment${L.length === 1 ? '' : 's'}</em></div>
      </div>${catLine}
      ${L.length ? Object.entries(months).map(([ym, arr]) => `<div class="group"><h4>${new Date(ym + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })} <span class="small">· paid ${money(sum(arr.filter((p) => p.dir !== 'in')))} · received ${money(sum(arr.filter((p) => p.dir === 'in')))}</span></h4>${arr.map((p) => payRow(p, !sc)).join('')}</div>`).join('')
        : '<div class="empty">No payments here for this period.</div>'}</div>`;
  }
  function renderPays() {
    const box = $('#view-pay'), keep = keepFocus(box), scopes = scopesFor(ui.pMode), split = scopes.length > 1;
    const any = scopes.some((sc) => filteredPays(sc).length);
    const bills = sortTodos(D.todos.filter((r) => r.bill && !r.done).filter(inScope(ui.pMode === 'business' || ui.pMode === 'personal' ? ui.pMode : null)));
    const billCard = bills.length ? `<div class="card bills" id="payBills"><div class="card-head"><h3>🔁 Bills to pay</h3><span class="muted small">Tap Pay to log it — check number filled in for you</span></div>
      ${limited('bills', bills, showCfg().bills, (r) => `<div class="mini b-${bucket(r)}"><span class="t" data-edit="${esc(r.id)}">${esc(r.title)}${r.bill.party ? ` <span class="muted small">to ${esc(r.bill.party)}</span>` : ''}</span><em>${esc(fmtDue(r) || 'Anytime')}</em><b>${r.bill.amount ? money(r.bill.amount) : ''}</b><button type="button" class="btn btn-sm btn-primary" data-done="${esc(r.id)}">Pay</button></div>`)}</div>` : '';
    const catOpts = [['all', 'Any category'], ...cats().map((c) => [c, c]), ['-', 'No category']];
    box.innerHTML = `${billCard}<div class="card" id="payMain"><div class="tools">
        <div class="addrow"><button class="btn btn-primary" type="button" data-new-pay="out">⬆ I paid…</button><button class="btn" type="button" data-new-pay="in">⬇ I received…</button><button class="btn" type="button" data-new-bill>🔁 New bill</button>
          <input type="search" data-mic placeholder="Search name, memo, check #" value="${esc(ui.pq)}" data-pq aria-label="Search payments"></div>
        <div class="filters">${seg('pMode', ui.pMode, MODES, 'modes')}</div>
        <div class="filters">
          <select data-sel="pRange" aria-label="Period">${[['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['lastyear', 'Last year'], ['all', 'All time']].map(([v, l]) => `<option value="${v}"${v === ui.pRange ? ' selected' : ''}>${l}</option>`).join('')}</select>
          ${seg('pMethod', ui.pMethod, [['all', 'Any'], ['check', '🧾 Checks'], ['cash', '💵 Cash'], ['card', '💳 Credit Card'], ['other', '🔸 Other']])}
          ${seg('pDir', ui.pDir, [['all', 'Both'], ['out', 'Paid'], ['in', 'Received']])}
          <select data-sel="pCat" aria-label="Category">${catOpts.map(([v, l]) => `<option value="${esc(v)}"${(ui.pCat || 'all') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
          ${any ? '<button type="button" class="linklike small" data-csv>⬇ Download CSV</button>' : ''}<button type="button" class="linklike small" data-report>📑 Year report</button>${D.trash.some((t) => t.list === 'pays') ? `<button type="button" class="linklike small" data-go-trash>🗑 Recently deleted (${D.trash.filter((t) => t.list === 'pays').length})</button>` : ''}
        </div></div>
      <div class="${split ? 'split' : ''}">${scopes.map((sc) => payColumn(sc, split)).join('')}</div></div>`;
    if (window.Voice) Voice.attach(box);
    restoreFocus(box, keep);
  }
  /* =====================================================
     NOTES: Titles (notebooks about anything) → cards (made with the "bullet button" builders) → written notes.
     Never on the calendar.
     records in D.notes:
       {t:'sec', name, icon, color, groupLabel, fields:[{k,label,type}], cardFields:[…], status, statusWord, view:'list'|'grid', sort:'az'|'new'}
       {t:'grp', sec, name, info:{k:v}}                       ← a card
       {t:'note', sec, grp, text, vals:{k:v}, extra:[{k,label,type}], links:[payId], photos, pin, resolved}
     ===================================================== */
  const FTYPES = { text: 'Text', amount: 'Amount ($)', number: 'Number', date: 'Date', long: 'Long text', link: 'Web link', phone: 'Phone (tap to call)', address: 'Address (tap for directions)', check: 'Yes / No', choice: 'Choice list' };
  const FIELD_PRESETS = [['Phone', 'phone'], ['Address', 'address'], ['Amount', 'amount'], ['Invoice #', 'text'], ['Order #', 'text'], ['Date', 'date'], ['Qty', 'number'], ['Item', 'text'], ['Price', 'amount'], ['Link', 'link']];
  const CARD_PRESETS = [['Contact', 'text'], ['Phone', 'phone'], ['Email', 'text'], ['Account #', 'text'], ['Address', 'address'], ['Website', 'link']];
  const N_ICONS = ['📝', '⚠️', '📦', '👤', '💡', '📘', '🎁', '🏠', '💼', '🧾', '🔧', '🚗', '💊', '🎓', '✈️', '🛒', '📌', '⭐'];
  const N_COLORS = ['#a3242f', '#c2571a', '#a87d00', '#2e7d4f', '#0f7c80', '#2b5fad', '#6b3fa0', '#5f6368'];
  const fk = () => 'f' + uid().slice(-7);
  const F = (label, type) => ({ k: fk(), label, type });
  const N_TEMPLATES = {
    blank: { label: 'Blank', icon: '📝', groupLabel: 'Cards', fields: [], cardFields: [], status: false, hint: 'Start from nothing' },
    discrepancies: { label: 'Discrepancies', icon: '⚠️', color: '#c2571a', groupLabel: 'Companies', fields: [['Amount', 'amount'], ['Invoice #', 'text'], ['Order #', 'text'], ['Item', 'text']], cardFields: [['Contact', 'text'], ['Phone', 'phone'], ['Address', 'address'], ['Account #', 'text']], status: true, statusWord: 'Resolved', hint: 'Wrong or missing items, by company' },
    contacts: { label: 'Contacts', icon: '👤', color: '#2b5fad', groupLabel: 'People', fields: [], cardFields: [['Phone', 'phone'], ['Email', 'text'], ['Address', 'address']], status: false, hint: 'People and how to reach them' },
    ideas: { label: 'Ideas', icon: '💡', color: '#a87d00', groupLabel: 'Topics', fields: [], cardFields: [], status: true, statusWord: 'Done', hint: 'Thoughts to come back to' },
    howto: { label: 'Instructions', icon: '📘', color: '#0f7c80', groupLabel: 'Topics', fields: [['Step', 'long']], cardFields: [], status: false, hint: 'How to do things' },
    gifts: { label: 'Gift ideas', icon: '🎁', color: '#6b3fa0', groupLabel: 'People', fields: [['Idea', 'text'], ['Price', 'amount'], ['Link', 'link']], cardFields: [['Sizes', 'text']], status: true, statusWord: 'Bought', hint: 'Ideas for each person' },
  };
  const abc = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base', numeric: true });
  const one = (w) => (/ies$/i.test(w) ? w.replace(/ies$/i, 'y') : /(ss|us)$/i.test(w) ? w : w.replace(/s$/i, ''));
  const nById = (id) => D.notes.find((r) => r.id === id);
  const nSecs = () => D.notes.filter((r) => r.t === 'sec').sort((a, b) => abc(a.name, b.name));
  const nGrpsRaw = (sec) => D.notes.filter((r) => r.t === 'grp' && r.sec === sec);
  const nItems = (sec, grp) => D.notes.filter((r) => r.t === 'note' && r.sec === sec && (grp === undefined || (r.grp || '') === grp));
  const cardAct = (sec, gid) => Math.max(0, ...nItems(sec, gid).map((n) => n.updatedAt || n.createdAt || 0), ...(gid ? [(nById(gid) || {}).createdAt || 0] : []));
  const nGrps = (sec) => { const s = nById(sec), L = nGrpsRaw(sec); return s && s.sort === 'new' ? L.sort((a, b) => cardAct(sec, b.id) - cardAct(sec, a.id) || abc(a.name, b.name)) : L.sort((a, b) => abc(a.name, b.name)); };
  const hasStatus = (sec) => !sec || sec.status !== false; // titles made before this option keep Resolve
  const statusWord = (sec) => (sec && sec.statusWord) || 'Resolved';
  const cardWord = (sec) => one((sec && sec.groupLabel) || 'Cards');
  const isDone = (n) => n.resolved && hasStatus(nById(n.sec));
  const noteFields = (n) => { const sec = nById(n.sec); return [...cxDefs('note'), ...((sec && sec.fields) || []), ...(n.extra || [])]; };
  const fieldVal = (f, v) => v === undefined || v === '' || v === null ? '' : f.type === 'check' ? (v === true || v === 'Yes' ? 'Yes' : '') : f.type === 'amount' ? money(v) : f.type === 'date' ? fmtDate(v, true) : String(v);
  const safeUrl = (u) => { const s = String(u || '').trim(); return /^https?:\/\//i.test(s) ? s : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(s) ? 'https://' + s : ''; };
  const fKind = (f) => (f.type === 'phone' || (f.type === 'text' && /^(phone|tel|telephone|cell|mobile|fax)\b/i.test(f.label)) ? 'phone' : f.type === 'address' || ((f.type === 'text' || f.type === 'long') && /^(address|location|street)\b/i.test(f.label)) ? 'address' : f.type);
  const valHtml = (f, v) => { const t = fieldVal(f, v); if (!t) return ''; if (fKind(f) === 'phone') return phoneHtml(t); if (fKind(f) === 'address') return addrHtml(t); if (f.type === 'link' && safeUrl(t)) return `<a href="${esc(safeUrl(t))}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`; return esc(t).replace(/\n/g, '<br>'); };
  function noteHead(n) {
    const first = (n.text || '').split('\n')[0].trim();
    return first || noteFields(n).map((f) => fieldVal(f, (n.vals || {})[f.k])).filter(Boolean).join(' · ') || 'Note';
  }
  // one short line about a note: its sections, then the start of its text
  function noteBrief(n, max = 140) {
    const parts = noteFields(n).map((f) => { const v = fieldVal(f, (n.vals || {})[f.k]); return v ? `${f.label} ${v}` : ''; }).filter(Boolean);
    const t = (n.text || '').replace(/\s+/g, ' ').trim(), out = [parts.join(' · '), t].filter(Boolean).join(' — ') || ((n.photos || []).length ? '📎 attachment' : 'Note');
    return out.length > max ? out.slice(0, max - 1) + '…' : out;
  }
  const noteSort = (a, b) => (isDone(a) ? 1 : 0) - (isDone(b) ? 1 : 0) || (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0);
  const nClosed = () => (ui.nClosed ||= {});
  const nOpenCards = () => (ui.nOpenCards ||= {});
  const hue = (s) => { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const initials = (s) => String(s || '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '•';
  const shortDate = (t) => fmtDate(toISO(new Date(t || Date.now())), true);
  // links to payments / credit memos
  function payLabel(p) {
    if (!p) return '(deleted)';
    if (isMemo(p)) return `📄 Credit memo${p.memoNo ? ' #' + p.memoNo : ''} · ${p.dir === 'in' ? 'from' : 'to'} ${p.party || '—'} · ${money(p.amount)}`;
    return `${(METHODS[p.method] || METHODS.other)[0]} ${p.dir === 'in' ? 'From' : 'To'} ${p.party || '—'} · ${money(p.amount)} · ${fmtDate(p.date || today(), true)}`;
  }
  const linkChip = (id, removable) => { const p = D.pays.find((x) => x.id === id); return `<span class="nlink${p ? '' : ' gone'}">${p ? `<button type="button" class="linklike" data-nlink-open="${esc(id)}">${esc(payLabel(p))}</button>` : '🔗 (deleted)'}${removable ? `<button type="button" class="x" data-nlink-del="${esc(id)}" aria-label="Remove link">✕</button>` : ''}</span>`; };
  const linkedNotes = (payId) => D.notes.filter((n) => n.t === 'note' && (n.links || []).includes(payId));
  const noteLinkBtn = (p) => { const L = linkedNotes(p.id); return L.length ? `<button type="button" class="ic" data-nedit="${esc(L[0].id)}" title="In Notes: ${esc(L.map(noteHead).join(', '))}" aria-label="Open the linked note">📝</button>` : ''; };
  const amountTotals = (fields, items) => fields.filter((f) => f.type === 'amount').map((f) => { const t = round2(items.reduce((s, n) => s + (+((n.vals || {})[f.k]) || 0), 0)); return t ? `${esc(f.label)} ${money(t)}` : ''; }).filter(Boolean).join(' · ');

  // one note, written out: "Amount — $45.50", then the text
  function noteRow(n, showWhere) {
    const sec = nById(n.sec), g = n.grp && nById(n.grp), st = hasStatus(sec), done = isDone(n);
    const lines = noteFields(n).map((f) => { const v = valHtml(f, (n.vals || {})[f.k]); return v ? `<div class="nline${f.type === 'long' ? ' long' : ''}"><span class="nlab">${esc(f.label)}</span><span class="nval${f.type === 'amount' ? ' money' : ''}">${v}</span></div>` : ''; }).join('');
    const links = (n.links || []).length ? `<div class="nlinks">${n.links.map((id) => linkChip(id)).join('')}</div>` : '';
    const atts = (n.photos || []).length ? `<div class="natt">${photoThumb(n)}</div>` : '';
    return `<article class="nnote${done ? ' done' : ''}${n.pin ? ' pinned' : ''}">
      <div class="nnote-main" data-nedit="${esc(n.id)}" title="Tap to open">
        ${showWhere ? `<div class="nwhere">${esc(sec ? sec.name : '')}${g ? ' › ' + esc(g.name) : ''}</div>` : ''}
        ${lines ? `<div class="nlines">${lines}</div>` : ''}${n.text ? `<p class="ntext">${esc(n.text).replace(/\n/g, '<br>')}</p>` : ''}${!lines && !n.text && !atts && !links ? '<p class="muted">(empty note)</p>' : ''}
      </div>${links}${atts}
      <footer class="nfoot"><span class="muted small">${done ? `✓ ${esc(statusWord(sec))} · ` : ''}${esc(shortDate(n.createdAt))}${n.updatedAt && n.createdAt && n.updatedAt - n.createdAt > 60000 ? ' · edited ' + esc(shortDate(n.updatedAt)) : ''}</span>
        <span class="nacts">${st ? `<button type="button" class="nact" data-nres="${esc(n.id)}">${done ? '↺ Reopen' : '✓ ' + esc(statusWord(sec))}</button>` : ''}<button type="button" class="nact${n.pin ? ' on' : ''}" data-npin="${esc(n.id)}" title="${n.pin ? 'Take off Home' : 'Show on Home'}">${n.pin ? '★ On Home' : '☆ Home'}</button><button type="button" class="nact" data-nedit="${esc(n.id)}">✎ Edit</button><button type="button" class="nact del" data-ndel="${esc(n.id)}" aria-label="Delete note">✕</button></span></footer></article>`;
  }
  function noteCard(sec, g, items, forceOpen) {
    const gid = g ? g.id : '', name = g ? g.name : 'No ' + cardWord(sec).toLowerCase();
    const key = 'g:' + sec.id + ':' + gid, open = forceOpen || nOpenCards()[key];
    const st = hasStatus(sec), op = st ? items.filter((n) => !n.resolved) : items, tot = amountTotals(sec.fields || [], op);
    const latest = [...items].sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))[0];
    const infoF = (sec.cardFields || []), info = (g && g.info) || {};
    const infoBrief = infoF.map((f) => fieldVal(f, info[f.k])).filter(Boolean).slice(0, 2).join(' · ');
    const count = !items.length ? 'No notes yet' : st ? (op.length ? `${op.length} open` : `All ${statusWord(sec).toLowerCase()}`) + (op.length && items.length > op.length ? ` · ${items.length - op.length} ${statusWord(sec).toLowerCase()}` : '') : `${items.length} note${items.length === 1 ? '' : 's'}`;
    const infoLines = g ? infoF.map((f) => { const v = valHtml(f, info[f.k]); return v ? `<div class="nline${f.type === 'long' ? ' long' : ''}"><span class="nlab">${esc(f.label)}</span><span class="nval">${v}</span></div>` : ''; }).join('') : '';
    return `<details class="ncard" data-ncol="${esc(key)}" style="--h:${hue(name)}" ${open ? 'open' : ''}>
      <summary>
        <span class="nsum"><span class="nname-row"><b class="nbadge${g ? '' : ' none'}">${esc(name)}</b>${items.length ? `<i class="ncount">${count}</i>` : ''}</span>${infoBrief ? `<span class="ninfo-b">${esc(infoBrief)}</span>` : ''}
          ${items.length ? `<span class="nprev">${[...items].sort(noteSort).slice(0, 3).map((n) => `<span class="nprev-l${isDone(n) ? ' done' : ''}">${esc(noteBrief(n))}</span>`).join('')}${items.length > 3 ? `<span class="nprev-more">+${items.length - 3} more</span>` : ''}</span>` : '<span class="nprev-more">No notes yet</span>'}
          ${tot ? `<span class="ntot">${tot}</span>` : ''}</span>
        <button type="button" class="nplus" data-nnew="${esc(sec.id)}" data-grp="${esc(gid)}" title="Add a note to ${esc(name)}" aria-label="Add a note to ${esc(name)}">＋</button><span class="nchev" aria-hidden="true"></span></summary>
      <div class="nbody">
        ${g && (infoF.length || infoLines) ? `<div class="ninfo">${infoLines ? `<div class="nlines">${infoLines}</div>` : `<span class="muted small">No ${esc(cardWord(sec).toLowerCase())} info yet.</span>`}<button type="button" class="nact" data-ncard-edit="${esc(gid)}">✎ ${esc(cardWord(sec))} info</button></div>` : g ? `<div class="ninfo slim"><button type="button" class="nact" data-ncard-edit="${esc(gid)}">✎ Rename or add ${esc(cardWord(sec).toLowerCase())} info</button></div>` : ''}
        ${items.length ? items.sort(noteSort).map((n) => noteRow(n)).join('') : '<p class="muted small">No notes yet — tap ＋ to write one.</p>'}</div></details>`;
  }
  function renderNotes() {
    const box = $('#view-notes'); if (!box) return;
    const a0 = document.activeElement, keep = a0 && box.contains(a0) && a0.matches('[data-nq]') ? { v: a0.value, p: a0.selectionStart } : null;
    const q = (ui.nq || '').trim().toLowerCase(), C = nClosed();
    const match = (n) => { if (!q) return true; const sec = nById(n.sec), g = n.grp && nById(n.grp); return [n.text, sec && sec.name, g && g.name, ...Object.values(n.vals || {}), ...Object.values((g && g.info) || {}), ...(n.links || []).map((id) => payLabel(D.pays.find((x) => x.id === id)))].join(' ').toLowerCase().includes(q); };
    const secs = nSecs();
    const secHtml = secs.map((sec) => {
      const grps = nGrps(sec.id), lbl = sec.groupLabel || 'Cards', st = hasStatus(sec);
      const all = nItems(sec.id).filter((n) => ui.nResolved !== false || !isDone(n)), hits = all.filter(match);
      const cards = [...grps, null].map((g) => {
        const gid = g ? g.id : '', items = hits.filter((n) => (n.grp || '') === gid);
        const nameHit = g && q && [g.name, ...Object.values(g.info || {})].join(' ').toLowerCase().includes(q);
        if (q && !items.length && !nameHit) return '';
        if (!g && !items.length) return '';
        return noteCard(sec, g, items, !!q && items.length > 0);
      }).join('');
      if (q && !cards && !sec.name.toLowerCase().includes(q)) return '';
      const op = nItems(sec.id).filter((n) => !st || !n.resolved), tot = amountTotals(sec.fields || [], op);
      return `<details class="card nsec" data-ncol="s:${esc(sec.id)}" style="--tc:${esc(sec.color || N_COLORS[0])}" ${C['s:' + sec.id] && !q ? '' : 'open'}><summary>
          <span class="nsec-ic" aria-hidden="true">${esc(sec.icon || '📝')}</span>
          <span class="nsec-t"><h3>${esc(sec.name)}</h3>${tot ? `<span class="nbrief">${tot}</span>` : ''}
            <span class="nsec-prev">${(() => {
              const rows = [...grps.map((g) => [g, nItems(sec.id, g.id)]), [null, nItems(sec.id, '')]].filter(([g, L]) => g || L.length).map(([g, L]) => { const top = [...L].sort(noteSort)[0]; return `<span class="nsec-pl"><b>${esc(g ? g.name : 'No ' + cardWord(sec).toLowerCase())}</b>${top ? ' — ' + esc(noteBrief(top, 110)) + (L.length > 1 ? ` <i>+${L.length - 1}</i>` : '') : ' <i>no notes yet</i>'}</span>`; });
              return rows.length ? rows.slice(0, 6).join('') + (rows.length > 6 ? `<span class="nsec-pl"><i>+${rows.length - 6} more ${esc(lbl.toLowerCase())}</i></span>` : '') : `<span class="nsec-pl"><i>Empty — tap ＋ Note to start.</i></span>`;
            })()}</span></span>
          <span class="nsec-acts"><button type="button" class="btn btn-sm btn-primary" data-nnew="${esc(sec.id)}" data-grp="">＋ Note</button><button type="button" class="btn btn-sm" data-ngrp-add="${esc(sec.id)}">＋ ${esc(one(lbl))}</button><button type="button" class="btn btn-sm" data-nsec-edit="${esc(sec.id)}" title="Edit this title" aria-label="Edit this title">✏️</button></span></summary>
        <div class="ncards ${sec.view === 'grid' ? 'grid' : 'list'}">${cards || `<p class="muted">No ${esc(lbl.toLowerCase())} yet — tap ＋ ${esc(one(lbl))}.</p>`}</div></details>`;
    }).join('');
    box.innerHTML = `<div class="card" id="notesTop"><div class="tools">
      <div class="addrow"><button class="btn btn-primary" type="button" data-nsec-new>＋ New title</button>${secs.length ? '<button class="btn" type="button" data-nnew="">＋ Note</button>' : ''}
        <input type="search" data-mic placeholder="Search all notes" value="${esc(ui.nq || '')}" data-nq aria-label="Search notes"></div>
      <div class="filters"><label class="tog"><input type="checkbox" data-nres-show ${ui.nResolved !== false ? 'checked' : ''}> Show finished</label>
        ${secs.length ? '<button type="button" class="linklike small" data-ncol-all="0">Open all</button><button type="button" class="linklike small" data-ncol-all="1">Close all</button>' : ''}
        ${D.trash.some((t) => t.list === 'notes') ? '<button type="button" class="linklike small" data-go-trash>🗑 Recently deleted</button>' : ''}
        <span class="muted small">Notes never show on the calendar.</span></div></div></div>
      ${secHtml || (secs.length ? '<div class="card"><p class="muted">No notes match.</p></div>' : `<div class="card"><div class="empty">📝 No notes yet.<br><small>Make a title for anything you want to remember — then cards inside it, and notes on each card.</small><br><br><button type="button" class="btn btn-primary" data-nsec-new>＋ New title</button></div></div>`)}`;
    if (window.Voice) Voice.attach(box);
    if (keep) { const i = $('[data-nq]', box); i.value = keep.v; i.focus(); try { i.setSelectionRange(keep.p, keep.p); } catch (_) { /* ignore */ } }
  }
  function newGroup(secId, name) {
    name = (name || '').trim(); if (!name) return null;
    const have = nGrpsRaw(secId).find((g) => g.name.toLowerCase() === name.toLowerCase()); if (have) return have;
    const g = { id: uid(), t: 'grp', sec: secId, name, info: {}, createdAt: Date.now() }; upsert('notes', g); return g;
  }
  // a list of sections (fields) you can name, type, remove and add — used for card info and for notes
  function fieldEditor(host, start, presets, opt = {}) {
    const L = clone(start || []);
    const sync = () => {
      $$('[data-fl]', host).forEach((i) => { L[+i.dataset.fl].label = i.value; }); $$('[data-ft]', host).forEach((i) => { L[+i.dataset.ft].type = i.value; });
      $$('[data-fo]', host).forEach((i) => { L[+i.dataset.fo].options = i.value.split(',').map((x) => x.trim()).filter(Boolean); });
      $$('[data-flist]', host).forEach((i) => { L[+i.dataset.flist].list = i.checked; });
    };
    const paint = () => {
      host.innerHTML = `${L.length ? L.map((f, i) => `<div class="fblock"><div class="frow"><span class="fgrip" aria-hidden="true">${i + 1}</span><input data-fl="${i}" value="${esc(f.label)}" placeholder="${esc(opt.word || 'Section')} name" aria-label="Name"><select data-ft="${i}" aria-label="Kind">${Object.entries(FTYPES).map(([k, l]) => `<option value="${k}"${k === f.type ? ' selected' : ''}>${l}</option>`).join('')}</select><button type="button" class="ic" data-fup="${i}" title="Move up" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button type="button" class="ic x" data-fdel="${i}" title="Remove" aria-label="Remove">✕</button></div>
          ${f.type === 'choice' || opt.list ? `<div class="frow fsub">${f.type === 'choice' ? `<input data-fo="${i}" value="${esc((f.options || []).join(', '))}" placeholder="Choices, separated by commas — e.g. Ground, Express, Pickup" aria-label="Choices">` : '<span></span>'}${opt.list ? `<label class="tog small"><input type="checkbox" data-flist="${i}" ${f.list ? 'checked' : ''}> show on the list</label>` : ''}</div>` : ''}</div>`).join('') : '<p class="muted small">None yet.</p>'}
        <div class="bullets">${presets.filter(([l]) => !L.some((f) => f.label.toLowerCase() === l.toLowerCase())).map(([l, t, o]) => `<button type="button" class="bullet" data-fpre="${esc(l)}" data-type="${t}" data-opts="${esc(o || '')}">＋ ${esc(l)}</button>`).join('')}<button type="button" class="bullet" data-fadd>＋ Other…</button></div>`;
    };
    host.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('[data-fadd]')) { sync(); L.push(F('', 'text')); paint(); const I = $$('[data-fl]', host); I[I.length - 1].focus(); }
      const pre = t.closest('[data-fpre]'); if (pre) { sync(); const f = F(pre.dataset.fpre, pre.dataset.type); if (pre.dataset.opts) f.options = pre.dataset.opts.split(','); L.push(f); paint(); }
      const d = t.closest('[data-fdel]'); if (d) { sync(); L.splice(+d.dataset.fdel, 1); paint(); }
      const u = t.closest('[data-fup]'); if (u && +u.dataset.fup > 0) { sync(); const i = +u.dataset.fup; [L[i - 1], L[i]] = [L[i], L[i - 1]]; paint(); }
    });
    host.addEventListener('change', (e) => { if (e.target.matches('[data-ft]')) { sync(); paint(); const s = host.querySelector(`[data-fo="${e.target.dataset.ft}"]`); if (s) s.focus(); } });
    paint();
    return () => { sync(); return L.filter((f) => f.label.trim()).map((f) => ({ ...f, label: f.label.trim() })); };
  }
  async function groupAddDialog(secId) {
    const sec = nById(secId); if (!sec) return;
    const g = await cardDialog(null, secId);
    if (g) { nOpenCards()['g:' + secId + ':' + g.id] = 1; delete nClosed()['s:' + secId]; saveUi(); refresh(); }
  }
  // a card: its name and its fixed info (contact, phone, account #…)
  async function cardDialog(rec, secId) {
    const sec = nById(rec ? rec.sec : secId); if (!sec) return null;
    const w = cardWord(sec), g = rec ? clone(rec) : { id: uid(), t: 'grp', sec: sec.id, name: '', info: {}, createdAt: Date.now() };
    const body = document.createElement('div');
    const infoF = sec.cardFields || [];
    body.innerHTML = `<label class="field"><span>${esc(w)} name *</span><input name="gname" data-mic autocomplete="off" value="${esc(g.name)}" placeholder="Name"></label>
      ${infoF.length ? `<div class="form-grid">${infoF.map((f) => fField(f, (g.info || {})[f.k], 'data-gv')).join('')}</div>` : ''}
      <p class="muted small">${infoF.length ? 'This info stays at the top of the card.' : `Want a phone, contact or account # on every ${esc(w.toLowerCase())}?`} <button type="button" class="linklike small" data-to-sec>Change the ${esc(w.toLowerCase())} info sections</button></p>
      ${rec ? `<hr><button type="button" class="btn btn-sm btn-danger" data-gdel>🗑 Delete this ${esc(w.toLowerCase())} and its notes</button>` : ''}`;
    if (window.Voice) Voice.attach(body);
    let act = null;
    body.addEventListener('click', (e) => { if (e.target.closest('[data-to-sec]')) { act = 'sec'; closeModal(null); } if (e.target.closest('[data-gdel]')) { act = 'del'; closeModal(null); } });
    setTimeout(() => body.querySelector('[name=gname]').focus(), 60);
    const ok = await modal({ title: rec ? `✎ ${esc(g.name)}` : `＋ New ${esc(w.toLowerCase())} in “${esc(sec.name)}”`, body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Save', cls: 'btn-primary', validate: (b) => { const i = b.querySelector('[name=gname]'); if (!i.value.trim()) { i.focus(); return false; } return true; } }] });
    if (act === 'sec') { setTimeout(() => sectionDialog(sec), 30); return null; }
    if (act === 'del') {
      const items = nItems(sec.id, g.id);
      if (!(await confirmBox(`Delete “${g.name}”?`, `It and its ${items.length} note${items.length === 1 ? '' : 's'} move to Recently deleted (kept 30 days).`, 'Delete', true))) return null;
      toTrash([...items.map((n) => n.id), g.id]); toast(`“${g.name}” moved to Recently deleted`, '', { label: 'Undo', fn: undoLast }); return null;
    }
    if (!ok) return null;
    const name = body.querySelector('[name=gname]').value.trim();
    if (!rec) { const dup = nGrpsRaw(sec.id).find((x) => x.name.toLowerCase() === name.toLowerCase()); if (dup) { toast(`“${dup.name}” is already there.`); return dup; } }
    const info = { ...(g.info || {}) };
    infoF.forEach((f) => { const v = fRead(body.querySelector(`[data-gv="${f.k}"]`), f); if (v === undefined) delete info[f.k]; else info[f.k] = v; });
    const out = { ...g, name, info }; upsert('notes', out); return out;
  }
  async function sectionDialog(rec) {
    const sec = rec ? clone(rec) : { id: uid(), t: 'sec', name: '', icon: '📝', color: N_COLORS[0], groupLabel: 'Cards', fields: [], cardFields: [], status: false, statusWord: 'Resolved', view: 'list', sort: 'az', createdAt: Date.now() };
    if (rec && sec.status === undefined) sec.status = true;
    let cards = rec ? nGrps(sec.id).map((g) => ({ id: g.id, name: g.name })) : [];
    const body = document.createElement('div');
    const st = { icon: sec.icon || '📝', color: sec.color || N_COLORS[0], view: sec.view || 'list', sort: sec.sort || 'az', status: !!sec.status };
    body.innerHTML = `${rec ? '' : `<div class="field"><span>Start from</span><div class="ntpls">${Object.entries(N_TEMPLATES).map(([k, t]) => `<button type="button" class="ntpl${k === 'blank' ? ' on' : ''}" data-tpl="${k}"><b>${t.icon} ${esc(t.label)}</b><small>${esc(t.hint)}</small></button>`).join('')}</div></div>`}
      <div class="form-grid"><label class="field"><span>Title *</span><input name="sname" data-mic value="${esc(sec.name)}" placeholder="e.g. Discrepancies, House projects, Gift ideas…"></label>
        <label class="field"><span>You keep notes about… <small class="muted">(each one gets its own card)</small></span><input name="glabel" value="${esc(sec.groupLabel || '')}" placeholder="e.g. Companies, People, Rooms, Topics" list="dlCardWords"></label></div>
      <p class="muted small" style="margin:-4px 0 10px">Cards are the <b>things</b> you write about (a company, a person, a room). Details like Amount or Invoice # are <b>sections</b> — set them further down.</p>
      <datalist id="dlCardWords">${['Companies', 'People', 'Topics', 'Rooms', 'Projects', 'Places', 'Customers', 'Vendors', 'Cards'].map((x) => `<option value="${x}">`).join('')}</datalist>
      <div class="field"><span>Icon & color</span><div class="nicons">${N_ICONS.map((i) => `<button type="button" class="nicon" data-icon="${i}">${i}</button>`).join('')}</div>
        <div class="ncolors">${N_COLORS.map((c) => `<button type="button" class="ncolor" data-color="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}</div></div>
      <div class="form-grid">
        <div class="field"><span>Show cards as</span><div class="seg" data-st="view"><button type="button" data-v="list">☰ List</button><button type="button" data-v="grid">▦ Grid</button></div></div>
        <div class="field"><span>Order of cards</span><div class="seg" data-st="sort"><button type="button" data-v="az">A → Z</button><button type="button" data-v="new">Newest activity</button></div></div>
      </div>
      <div class="field"><label class="tog"><input type="checkbox" name="sstatus" ${st.status ? 'checked' : ''}> Notes can be marked finished</label>
        <span class="nstat-word ${st.status ? '' : 'hidden'}">— called <input name="sword" value="${esc(sec.statusWord || 'Resolved')}" list="dlStatWords" aria-label="Word for finished"></span>
        <datalist id="dlStatWords">${['Resolved', 'Done', 'Bought', 'Paid', 'Fixed', 'Closed'].map((x) => `<option value="${x}">`).join('')}</datalist></div>
      <h4 class="nh"><span data-cw-pl>Cards</span> <span class="muted small">— the bullet buttons you build with (listed A→Z)</span></h4>
      <div data-glist></div>
      <div class="frow"><input data-gnew placeholder="Add one… (press Enter)" aria-label="New card"><button type="button" class="btn btn-sm" data-gadd>＋ Add</button></div>
      <h4 class="nh">Info at the top of each <span data-cw>card</span> <span class="muted small">— e.g. contact, phone, account #</span></h4><div data-cfields></div>
      <h4 class="nh">Sections in each note <span class="muted small">— the note text is always there; any note can add its own extra sections</span></h4><div data-nfields></div>
      ${rec ? '<hr><button type="button" class="btn btn-sm btn-danger" data-sdel>🗑 Delete this title and everything in it</button>' : ''}`;
    let getC = fieldEditor(body.querySelector('[data-cfields]'), sec.cardFields, CARD_PRESETS);
    let getN = fieldEditor(body.querySelector('[data-nfields]'), sec.fields, FIELD_PRESETS);
    const gl = () => body.querySelector('[name=glabel]').value.trim() || 'Cards';
    const syncG = () => { $$('[data-gl]', body).forEach((i) => { cards[+i.dataset.gl].name = i.value; }); };
    const paintG = () => {
      body.querySelector('[data-glist]').innerHTML = cards.length ? `<div class="bullets">${cards.map((g, i) => `<span class="bullet edit"><input data-gl="${i}" value="${esc(g.name)}" aria-label="Name" size="${Math.max(4, g.name.length)}"><button type="button" class="x" data-gdel="${i}" aria-label="Remove">✕</button></span>`).join('')}</div>` : '<p class="muted small">None yet — you can also add them while writing a note.</p>';
      body.querySelector('[data-cw]').textContent = one(gl()).toLowerCase(); body.querySelector('[data-cw-pl]').textContent = gl();
    };
    const paintSt = () => {
      $$('[data-icon]', body).forEach((b) => b.classList.toggle('on', b.dataset.icon === st.icon));
      $$('[data-color]', body).forEach((b) => b.classList.toggle('on', b.dataset.color === st.color));
      $$('.seg[data-st] button', body).forEach((b) => b.classList.toggle('on', st[b.closest('.seg').dataset.st] === b.dataset.v));
      body.querySelector('.nstat-word').classList.toggle('hidden', !body.querySelector('[name=sstatus]').checked);
    };
    const addG = () => { const i = body.querySelector('[data-gnew]'), v = i.value.trim(); if (!v) return; syncG(); if (!cards.some((g) => g.name.trim().toLowerCase() === v.toLowerCase())) cards.push({ id: null, name: v }); cards.sort((a, b) => abc(a.name, b.name)); i.value = ''; paintG(); i.focus(); };
    let delSec = false;
    body.addEventListener('click', (e) => {
      const t = e.target;
      const tp = t.closest('[data-tpl]'); if (tp) {
        const T = N_TEMPLATES[tp.dataset.tpl]; $$('[data-tpl]', body).forEach((b) => b.classList.toggle('on', b === tp));
        const nm = body.querySelector('[name=sname]'); if (!nm.value.trim() || Object.values(N_TEMPLATES).some((x) => x.label === nm.value.trim())) nm.value = tp.dataset.tpl === 'blank' ? '' : T.label;
        body.querySelector('[name=glabel]').value = T.groupLabel; st.icon = T.icon; st.color = T.color || N_COLORS[0];
        body.querySelector('[name=sstatus]').checked = !!T.status; body.querySelector('[name=sword]').value = T.statusWord || 'Resolved';
        const cf = body.querySelector('[data-cfields]'), nf = body.querySelector('[data-nfields]'), cf2 = cf.cloneNode(false), nf2 = nf.cloneNode(false); cf.replaceWith(cf2); nf.replaceWith(nf2);
        getC = fieldEditor(cf2, T.cardFields.map(([l, ty]) => F(l, ty)), CARD_PRESETS); getN = fieldEditor(nf2, T.fields.map(([l, ty]) => F(l, ty)), FIELD_PRESETS);
        paintG(); paintSt(); return;
      }
      const ic = t.closest('[data-icon]'); if (ic) { st.icon = ic.dataset.icon; paintSt(); return; }
      const co = t.closest('[data-color]'); if (co) { st.color = co.dataset.color; paintSt(); return; }
      const sg = t.closest('.seg[data-st] button'); if (sg) { st[sg.closest('.seg').dataset.st] = sg.dataset.v; paintSt(); return; }
      if (t.closest('[data-gadd]')) addG();
      const gd = t.closest('[data-gdel]'); if (gd) { syncG(); cards.splice(+gd.dataset.gdel, 1); paintG(); }
      if (t.closest('[data-sdel]')) { delSec = true; closeModal(null); }
    });
    body.addEventListener('change', (e) => { if (e.target.matches('[name=sstatus]')) paintSt(); });
    body.addEventListener('input', (e) => { if (e.target.matches('[name=glabel]')) paintG(); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-gnew]')) { e.preventDefault(); e.stopPropagation(); addG(); } });
    paintG(); paintSt();
    if (window.Voice) Voice.attach(body);
    if (!rec) setTimeout(() => body.querySelector('[name=sname]').focus(), 60);
    const ok = await modal({ title: rec ? `✏️ Edit “${esc(sec.name)}”` : '＋ New title', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Save', cls: 'btn-primary', validate: (b) => { const i = b.querySelector('[name=sname]'); if (!i.value.trim()) { i.focus(); return false; } return true; } }] });
    if (delSec) {
      const items = nItems(sec.id);
      if (!(await confirmBox(`Delete “${sec.name}”?`, `The title, its ${nGrpsRaw(sec.id).length} cards and ${items.length} notes move to Recently deleted (kept 30 days).`, 'Delete', true))) return;
      toTrash([...items.map((n) => n.id), ...nGrpsRaw(sec.id).map((g) => g.id), sec.id]); toast(`“${sec.name}” moved to Recently deleted`, '', { label: 'Undo', fn: undoLast }); return;
    }
    if (!ok) return;
    syncG(); addG();
    const removed = nGrpsRaw(sec.id).filter((g) => !cards.some((x) => x.id === g.id)), lose = removed.flatMap((g) => nItems(sec.id, g.id));
    if (removed.length && lose.length && !(await confirmBox('Remove cards?', `${removed.map((g) => '“' + g.name + '”').join(', ')} ${removed.length === 1 ? 'has' : 'have'} ${lose.length} note${lose.length === 1 ? '' : 's'}. They’ll move to Recently deleted too.`, 'Remove', true))) return;
    upsert('notes', { ...sec, name: body.querySelector('[name=sname]').value.trim(), groupLabel: gl(), icon: st.icon, color: st.color, view: st.view, sort: st.sort,
      status: body.querySelector('[name=sstatus]').checked, statusWord: body.querySelector('[name=sword]').value.trim() || 'Resolved', cardFields: getC(), fields: getN() });
    cards.forEach((g) => { const nm = g.name.trim(); if (!nm) return; if (g.id) { const cur = nById(g.id); if (cur && cur.name !== nm) upsert('notes', { ...clone(cur), name: nm }); } else newGroup(sec.id, nm); });
    if (removed.length) toTrash([...lose.map((n) => n.id), ...removed.map((g) => g.id)]);
    if (!rec) { delete nClosed()['s:' + sec.id]; saveUi(); show('notes'); }
  }
  async function noteDialog(rec, secId, grpId) {
    if (!nSecs().length) { sectionDialog(null); return; }
    const n = rec ? clone(rec) : { id: uid(), t: 'note', sec: secId || (nSecs()[0] || {}).id, grp: grpId || '', text: '', vals: {}, extra: [], links: [], pin: false, resolved: false, createdAt: Date.now() };
    const st = { sec: n.sec, grp: n.grp || '', extra: clone(n.extra || []), links: [...(n.links || [])], pickOpen: false };
    const body = document.createElement('div'), inner = document.createElement('div'), linkHost = document.createElement('div'), attHost = document.createElement('div');
    linkHost.className = 'field'; attHost.className = 'field'; body.append(inner, linkHost, attHost);
    const fieldInput = (f, v, extra) => fField(f, v, 'data-fv', extra ? ` <button type="button" class="linklike small" data-xdel="${esc(f.k)}" title="Remove this section from this note">✕</button>` : '');
    const draw = () => {
      const sec = nById(st.sec) || nSecs()[0], w = cardWord(sec);
      const keepVals = {}; $$('[data-fv]', inner).forEach((i) => { keepVals[i.dataset.fv] = i.type === 'checkbox' ? i.checked : i.value; });
      const text = inner.querySelector('[name=ntext]') ? inner.querySelector('[name=ntext]').value : n.text || '';
      const valOf = (f) => (f.k in keepVals ? keepVals[f.k] : (n.vals || {})[f.k] ?? '');
      inner.innerHTML = `<label class="field"><span>Title</span><select name="nsec">${nSecs().map((s) => `<option value="${esc(s.id)}"${s.id === sec.id ? ' selected' : ''}>${esc((s.icon || '📝') + ' ' + s.name)}</option>`).join('')}</select></label>
        <div class="field"><span>${esc(w)}</span><div class="bullets">${nGrps(sec.id).map((g) => `<button type="button" class="bullet${st.grp === g.id ? ' on' : ''}" data-ngpick="${esc(g.id)}">${esc(g.name)}</button>`).join('')}
          <span class="frow inline"><input data-ngnew placeholder="＋ New ${esc(w.toLowerCase())} (Enter)" aria-label="New ${esc(w.toLowerCase())}"></span></div></div>
        ${cxDefs('note').length || (sec.fields || []).length || st.extra.length ? `<div class="form-grid">${[...cxDefs('note'), ...(sec.fields || [])].map((f) => fieldInput(f, valOf(f), false)).join('')}${st.extra.map((f) => fieldInput(f, valOf(f), true)).join('')}</div>` : ''}
        <div class="xadd"><button type="button" class="linklike small" data-xadd>＋ Section for this note</button><span class="xform hidden"><input data-xname placeholder="Section name, e.g. Tracking #" aria-label="Section name"><select data-xtype aria-label="Kind">${Object.entries(FTYPES).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><label class="tog small"><input type="checkbox" data-xall> every note in “${esc(sec.name)}”</label><button type="button" class="btn btn-sm" data-xok>Add</button></span></div>
        <label class="field"><span>Note</span><textarea name="ntext" data-mic rows="4" placeholder="Write what you want to remember…">${esc(text)}</textarea></label>
        <div class="set-row"><label class="tog"><input type="checkbox" name="npin" ${n.pin ? 'checked' : ''}> ★ Show on Home</label>${hasStatus(sec) ? `<label class="tog"><input type="checkbox" name="nres" ${n.resolved ? 'checked' : ''}> ✓ ${esc(statusWord(sec))}</label>` : ''}
          <button type="button" class="linklike small" data-nsec-fields="${esc(sec.id)}">✏️ Edit this title</button></div>`;
      if (window.Voice) Voice.attach(inner);
    };
    const drawLinks = () => {
      const q = (linkHost.querySelector('[data-lq]') || {}).value || '';
      const ql = q.trim().toLowerCase(), cand = D.pays.filter((p) => !st.links.includes(p.id)).filter((p) => !ql || [payLabel(p), p.memo, p.checkNo, ...(p.invoices || [])].join(' ').toLowerCase().includes(ql)).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 8);
      linkHost.innerHTML = `<span>🔗 Linked payments & credit memos</span><div class="nlinks">${st.links.map((id) => linkChip(id, true)).join('')}<button type="button" class="linklike small" data-lpick>${st.pickOpen ? 'Done' : '＋ Link one'}</button></div>
        ${st.pickOpen ? `<div class="lpick"><input data-lq type="search" placeholder="Search name, amount, invoice #, check #" value="${esc(q)}" aria-label="Search payments">${cand.length ? cand.map((p) => `<button type="button" class="sitem" data-ladd="${esc(p.id)}"><b>${esc(payLabel(p))}</b>${(p.invoices || []).length ? `<em>Inv ${esc(p.invoices.join(', '))}</em>` : ''}</button>`).join('') : '<p class="muted small">Nothing found.</p>'}</div>` : ''}`;
    };
    draw(); drawLinks();
    const att = attachBox(attHost, n.photos, 'Add a picture or document');
    body.addEventListener('change', (e) => { if (e.target.matches('[name=nsec]')) { st.sec = e.target.value; st.grp = ''; draw(); } });
    body.addEventListener('input', (e) => { if (e.target.matches('[data-lq]')) { const p = e.target.selectionStart; drawLinks(); const i = linkHost.querySelector('[data-lq]'); i.focus(); try { i.setSelectionRange(p, p); } catch (_) { /* ignore */ } } });
    const addExtra = () => {
      const nm = inner.querySelector('[data-xname]').value.trim(); if (!nm) { inner.querySelector('[data-xname]').focus(); return; }
      const f = F(nm, inner.querySelector('[data-xtype]').value);
      if (inner.querySelector('[data-xall]').checked) { const sec = nById(st.sec); upsert('notes', { ...clone(sec), fields: [...(sec.fields || []), f] }); } else st.extra.push(f);
      draw(); const i = inner.querySelector(`[data-fv="${f.k}"]`); if (i) i.focus();
    };
    body.addEventListener('click', (e) => {
      const t = e.target;
      const g = t.closest('[data-ngpick]'); if (g) { st.grp = st.grp === g.dataset.ngpick ? '' : g.dataset.ngpick; $$('[data-ngpick]', inner).forEach((b) => b.classList.toggle('on', b.dataset.ngpick === st.grp)); return; }
      const fe = t.closest('[data-nsec-fields]'); if (fe) { closeModal(null); setTimeout(() => sectionDialog(nById(fe.dataset.nsecFields)), 30); return; }
      if (t.closest('[data-xadd]')) { inner.querySelector('.xform').classList.remove('hidden'); t.closest('[data-xadd]').classList.add('hidden'); inner.querySelector('[data-xname]').focus(); return; }
      if (t.closest('[data-xok]')) { addExtra(); return; }
      const xd = t.closest('[data-xdel]'); if (xd) { e.preventDefault(); st.extra = st.extra.filter((f) => f.k !== xd.dataset.xdel); draw(); return; }
      if (t.closest('[data-lpick]')) { st.pickOpen = !st.pickOpen; drawLinks(); const i = linkHost.querySelector('[data-lq]'); if (i) i.focus(); return; }
      const la = t.closest('[data-ladd]'); if (la) { st.links.push(la.dataset.ladd); drawLinks(); return; }
      const ld = t.closest('[data-nlink-del]'); if (ld) { e.stopPropagation(); st.links = st.links.filter((x) => x !== ld.dataset.nlinkDel); drawLinks(); return; }
      const lo = t.closest('[data-nlink-open]'); if (lo) { e.stopPropagation(); e.preventDefault(); return; } // inside the dialog a link just shows; open it from the list
    }, true);
    body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.target.matches('[data-ngnew]')) { e.preventDefault(); e.stopPropagation(); const gg = newGroup(st.sec, e.target.value); if (gg) { st.grp = gg.id; draw(); } }
      if (e.target.matches('[data-xname]')) { e.preventDefault(); e.stopPropagation(); addExtra(); }
      if (e.target.matches('[data-lq]')) { e.preventDefault(); e.stopPropagation(); }
    });
    const ok = await modal({ title: rec ? '📝 Edit note' : '📝 New note', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: rec ? 'Save' : 'Save note', cls: 'btn-primary' }] });
    if (!ok) { att.cleanup(); return; }
    const photos = await att.save(n.id);
    const pend = inner.querySelector('[data-ngnew]'); if (pend && pend.value.trim()) { const gg = newGroup(st.sec, pend.value); if (gg) st.grp = gg.id; }
    const sec = nById(st.sec), vals = {}, allF = [...cxDefs('note'), ...(sec.fields || []), ...st.extra];
    allF.forEach((f) => { const v = fRead(inner.querySelector(`[data-fv="${f.k}"]`), f); if (v !== undefined) vals[f.k] = v; });
    Object.entries(n.vals || {}).forEach(([k, v]) => { if (!allF.some((f) => f.k === k) && n.sec === st.sec && !(n.extra || []).some((f) => f.k === k)) vals[k] = v; }); // keep values of a title section you removed, in case it comes back
    const resEl = inner.querySelector('[name=nres]');
    upsert('notes', { ...n, sec: st.sec, grp: st.grp, vals, extra: st.extra, links: st.links, text: inner.querySelector('[name=ntext]').value.trim(), photos, pin: inner.querySelector('[name=npin]').checked, resolved: resEl ? resEl.checked : !!n.resolved });
    if (!rec) { nOpenCards()['g:' + st.sec + ':' + (st.grp || '')] = 1; delete nClosed()['s:' + st.sec]; saveUi(); refresh(); toast('Note saved 📝', 'ok'); }
  }
  function homeNotes() {
    const pins = D.notes.filter((r) => r.t === 'note' && r.pin && !isDone(r)).sort(noteSort);
    const secs = nSecs();
    return `<div class="card-head"><h3>📝 Notes</h3>${layout().hidden.includes('notes') ? '' : '<button type="button" class="linklike small" data-go="notes">See all</button>'}</div>
      ${pins.length ? limited('hnotes', pins, showCfg().due, (n) => { const s = nById(n.sec), g = n.grp && nById(n.grp); return `<div class="mini"><span>${esc((s && s.icon) || '★')}</span><span class="t" data-nedit="${esc(n.id)}">${esc(noteHead(n))}<small class="muted"> · ${esc(s ? s.name : '')}${g ? ' › ' + esc(g.name) : ''}</small></span></div>`; })
        : secs.length ? '<p class="muted small">Tap ☆ Home on a note to keep it here.</p>' : '<p class="muted small">No notes yet.</p>'}
      ${secs.length ? `<div class="chips">${secs.map((s) => { const c = nItems(s.id).filter((x) => !isDone(x)).length; return `<button type="button" class="chip" data-go="notes">${esc(s.icon || '📝')} ${esc(s.name)}${c ? ` <b>${c}</b>` : ''}</button>`; }).join('')}</div>` : ''}`;
  }

  /* ---------- READ VIEW: tapping an entry shows it written out; the text boxes appear only after ✎ Edit ---------- */
  const tapViews = () => showCfg().tap !== 'edit';
  const vLine = (label, html) => (html ? `<div class="nline"><span class="nlab">${esc(label)}</span><span class="nval">${html}</span></div>` : '');
  const vText = (t) => (t ? `<p class="vtext">${esc(t).replace(/\n/g, '<br>')}</p>` : '');
  function vAtts(rec) {
    const ids = (rec.photos || []).filter((x) => D.photos[x]); const miss = (rec.photos || []).length - ids.length;
    if (!ids.length && !miss) return '';
    return `<div class="vatts">${ids.map((x, i) => { const r = D.photos[x]; return r.file
      ? `<span class="att-file"><button type="button" class="linklike" data-vatt="${i}">${fileIcon(r.name)} <b>${esc(r.name)}</b></button><em>${kb(r.size || 0)}</em><button type="button" class="att-mini" data-vatt="${i}" title="View" aria-label="View">👁</button><button type="button" class="att-mini" data-vdl="${esc(x)}" title="Download" aria-label="Download">⬇</button></span>`
      : `<button type="button" class="vpic" data-vatt="${i}" title="View picture"><img src="${r.data}" alt="Picture ${i + 1}"></button>`; }).join('')}${miss ? `<span class="muted small">⏳ ${miss} still arriving</span>` : ''}</div>`;
  }
  function viewBody(kind, r) {
    const sc = SCOPES[r.scope] || SCOPES.business;
    if (kind === 'todo') {
      const steps = r.steps || [], kindTxt = r.special === 'birthday' ? '🎂 Birthday' : r.special === 'anniversary' ? '💍 Anniversary' : r.bill ? '💵 Bill' : '';
      return `<div class="vhead"><h2 class="vtitle${r.done ? ' done' : ''}">${r.star ? '★ ' : ''}${esc(showTitle(r))}</h2>${kindTxt ? `<span class="vtag">${kindTxt}</span>` : ''}${r.done ? '<span class="vtag ok">✓ Done</span>' : ''}</div>
        <div class="nlines">${vLine('When', r.due ? esc(fmtDue(r)) : '<span class="muted">Anytime</span>')}${vLine('Repeats', r.repeat && r.repeat !== 'none' && !r.special ? esc(REPEATS[r.repeat]) : '')}
          ${vLine('Remind me', r.lead !== undefined && r.lead !== '' && r.lead !== null ? esc((LEADS.find((x) => x[0] === +r.lead) || [0, r.lead + ' days before'])[1]) : '')}
          ${r.bill ? vLine('Amount', r.bill.amount ? money(r.bill.amount) : '') + vLine('Pay to', esc(r.bill.party || '')) + vLine('Pay by', esc((METHODS[r.bill.method] || [])[1] || '')) : ''}
          ${vLine('Phone', r.phone ? phoneHtml(r.phone) : '')}${vLine('Address', addrHtml(r.address))}${cxLines('todo', r)}
          ${vLine('Category', esc(r.cat || ''))}${vLine('For', `${sc[0]} ${sc[1]}`)}${r.done && r.doneAt ? vLine('Finished', esc(shortDate(r.doneAt))) : ''}</div>
        ${steps.length ? `<div class="vsteps">${steps.map((x, i) => `<label class="step${x.done ? ' ok' : ''}"><input type="checkbox" data-vstep="${i}" ${x.done ? 'checked' : ''}> ${esc(x.t)}</label>`).join('')}</div>` : ''}
        ${vText(r.notes)}${vAtts(r)}`;
    }
    if (kind === 'pay' || kind === 'memo') {
      const memo = isMemo(r), notes = linkedNotes(r.id);
      return `<div class="vhead"><h2 class="vtitle">${memo ? (r.dir === 'in' ? 'Credit from ' : 'Credit to ') : r.dir === 'in' ? 'Received from ' : 'Paid to '}${esc(r.party || '—')}</h2>
          <span class="vamt ${r.dir === 'in' ? 'in' : 'out'}">${memo ? '' : r.dir === 'in' ? '+' : '−'}${money(r.amount)}</span>${memo ? `<span class="vtag ${r.status === 'applied' ? 'ok' : ''}">${r.status === 'applied' ? '✓ Applied' : '○ Open'}</span>` : ''}</div>
        <div class="nlines">${vLine('Date', esc(fmtDate(r.date || today(), true)))}
          ${memo ? vLine('Credit memo #', esc(r.memoNo || '')) : vLine('Paid by', esc(`${(METHODS[r.method] || METHODS.other)[0]} ${(METHODS[r.method] || METHODS.other)[1]}`)) + vLine('Check #', r.method === 'check' ? esc(r.checkNo || '') : '') + vLine('Card', esc(cardTxt(r)))}
          ${vLine(invList(r).length > 1 ? 'Invoices' : 'Invoice', esc(invList(r).map((x) => '#' + x).join(', ')))}${vLine('Phone', r.phone ? phoneHtml(r.phone) : '')}${vLine('Address', addrHtml(r.address))}${cxLines(memo ? 'memo' : 'pay', r)}${vLine('Category', esc(r.cat || ''))}${vLine('For', `${sc[0]} ${sc[1]}`)}</div>
        ${vText(r.memo)}${vAtts(r)}
        ${notes.length ? `<div class="nlinks"><span class="muted small">📝 In Notes:</span>${notes.map((n) => `<span class="nlink"><button type="button" class="linklike" data-vgo="note:${esc(n.id)}">${esc(noteHead(n))}</button></span>`).join('')}</div>` : ''}`;
    }
    // note
    const sec = nById(r.sec), g = r.grp && nById(r.grp), done = isDone(r);
    const lines = noteFields(r).map((f) => vLine(f.label, valHtml(f, (r.vals || {})[f.k]))).join('');
    return `<div class="vhead"><span class="vcrumb">${esc((sec && sec.icon) || '📝')} ${esc(sec ? sec.name : '')}</span>${g ? `<b class="nbadge" style="--h:${hue(g.name)}">${esc(g.name)}</b>` : ''}${done ? `<span class="vtag ok">✓ ${esc(statusWord(sec))}</span>` : ''}${r.pin ? '<span class="vtag">★ On Home</span>' : ''}</div>
      ${lines ? `<div class="nlines">${lines}</div>` : ''}${vText(r.text)}
      ${(r.links || []).length ? `<div class="nlinks"><span class="muted small">🔗</span>${r.links.map((id) => { const p = D.pays.find((x) => x.id === id); return `<span class="nlink${p ? '' : ' gone'}">${p ? `<button type="button" class="linklike" data-vgo="pay:${esc(id)}">${esc(payLabel(p))}</button>` : '(deleted)'}</span>`; }).join('')}</div>` : ''}
      ${vAtts(r)}<p class="muted small">Added ${esc(shortDate(r.createdAt))}${r.updatedAt && r.createdAt && r.updatedAt - r.createdAt > 60000 ? ' · edited ' + esc(shortDate(r.updatedAt)) : ''}</p>`;
  }
  const findRec = (kind, id) => (kind === 'todo' ? D.todos.find((x) => x.id === id) : kind === 'note' ? nById(id) : D.pays.find((x) => x.id === id));
  // tap an entry: show it (or go straight to editing, if that's the setting)
  function openEntry(kind, rec, force) {
    if (!rec) return;
    if (kind === 'pay' && isMemo(rec)) kind = 'memo';
    if (!force && !tapViews()) { (kind === 'todo' ? todoDialog : kind === 'note' ? noteDialog : payDialog)(rec); return; }
    viewEntry(kind, rec.id);
  }
  async function viewEntry(kind, id) {
    for (let guard = 0; guard < 50; guard++) {
      const r = findRec(kind, id); if (!r) return;
      const body = document.createElement('div'); body.className = 'vview';
      body.innerHTML = viewBody(kind, r);
      body.addEventListener('click', (e) => {
        const a = e.target.closest('[data-vatt]'); if (a) { viewAtts((r.photos || []).filter((x) => D.photos[x]), +a.dataset.vatt); return; }
        const d = e.target.closest('[data-vdl]'); if (d) { const it = attItem(d.dataset.vdl, 0), b = it && it.blob(); if (b) download(b, it.name); else toast('Still arriving — try again in a moment.', 'err'); return; }
        const go = e.target.closest('[data-vgo]'); if (go) closeModal('go:' + go.dataset.vgo);
      });
      body.addEventListener('change', (e) => { const s = e.target.closest('[data-vstep]'); if (s) { const c = clone(findRec('todo', id)); c.steps[+s.dataset.vstep].done = s.checked; upsert('todos', c); s.closest('.step').classList.toggle('ok', s.checked); } });
      const B = [{ label: 'Close', value: null, cls: 'btn-ghost' }, { label: '🗑', value: 'del', cls: 'btn-ghost vdel' }];
      if (kind === 'todo') B.push({ label: r.star ? '★' : '☆', value: 'star', cls: 'btn-ghost' }, ...(!r.done && !r.special ? [{ label: '⏰ Snooze', value: 'snooze', cls: '' }] : []), { label: r.done ? '↺ Not done' : r.bill ? '💵 Pay' : '✓ Done', value: 'done', cls: '' });
      if (kind === 'memo') B.push({ label: r.status === 'applied' ? '○ Mark open' : '✓ Applied', value: 'mstat', cls: '' });
      if (kind === 'note') { B.push({ label: r.pin ? '★ Off Home' : '☆ Home', value: 'pin', cls: 'btn-ghost' }); if (hasStatus(nById(r.sec))) B.push({ label: isDone(r) ? '↺ Reopen' : '✓ ' + statusWord(nById(r.sec)), value: 'res', cls: '' }); }
      B.push({ label: '✎ Edit', value: 'edit', cls: 'btn-primary' });
      const v = await modal({ title: kind === 'todo' ? '🔮 Reminder' : kind === 'pay' ? '💵 Payment' : kind === 'memo' ? '📄 Credit memo' : '📝 Note', body, buttons: B });
      if (!v) return;
      const cur = findRec(kind, id); if (!cur) return;
      if (v === 'edit') {
        await (kind === 'todo' ? todoDialog : kind === 'note' ? noteDialog : payDialog)(cur);
        await new Promise((res) => setTimeout(res, 80));
        if (!$('#modal').classList.contains('hidden')) return; // the editor opened something else (e.g. Edit this title)
        continue;
      }
      if (v === 'del') { remove(kind === 'todo' ? 'todos' : kind === 'note' ? 'notes' : 'pays', cur, kind === 'todo' ? 'Reminder' : kind === 'note' ? 'Note' : kind === 'memo' ? 'Credit memo' : 'Payment'); return; }
      if (v === 'star') upsert('todos', { ...clone(cur), star: !cur.star });
      if (v === 'snooze') { snoozeDialog(id); return; }
      if (v === 'done') { if (cur.bill && !cur.done) { payBill(cur); return; } toggleDone(id); }
      if (v === 'mstat') upsert('pays', { ...clone(cur), status: cur.status === 'applied' ? 'open' : 'applied' });
      if (v === 'pin') upsert('notes', { ...clone(cur), pin: !cur.pin });
      if (v === 'res') upsert('notes', { ...clone(cur), resolved: !cur.resolved });
      if (String(v).startsWith('go:')) { const [, k, x] = String(v).split(':'); kind = k === 'note' ? 'note' : (D.pays.find((p) => p.id === x) && isMemo(D.pays.find((p) => p.id === x))) ? 'memo' : 'pay'; id = x; }
    }
  }

  /* ---------- CUSTOM FIELDS (Settings → 🧩 Custom fields): your own boxes on reminders, payments, credit memos and notes ----------
     definitions in D.cfg.fields = {todo, pay, memo, note}; values on each record in r.cx (notes: in n.vals) — removing a field keeps its values */
  const cxDefs = (area) => (((D.cfg && D.cfg.fields) || {})[area] || []);
  const bfHidden = (area) => (((D.cfg && D.cfg.hideBf) || {})[area] || []);
  const BUILTIN = {
    todo: [['repeat', 'Repeats'], ['lead', 'Remind me'], ['cat', 'Category'], ['star', 'Important'], ['phone', 'Phone'], ['address', 'Address'], ['notes', 'Notes'], ['steps', 'Checklist'], ['bill', 'It’s a bill'], ['att', 'Pictures & documents']],
    pay: [['inv', 'Invoice #'], ['cat', 'Category'], ['memo', 'Memo'], ['phone', 'Phone'], ['address', 'Address'], ['att', 'Pictures & documents']],
    memo: [['memoNo', 'Credit memo #'], ['inv', 'Invoice #'], ['cat', 'Category'], ['memo', 'Memo'], ['phone', 'Phone'], ['address', 'Address'], ['att', 'Pictures & documents']],
  };
  const CX_PRESETS = {
    todo: [['Location', 'address'], ['Contact', 'text'], ['Priority', 'choice', 'High,Medium,Low'], ['Cost', 'amount'], ['Web link', 'link'], ['Order #', 'text']],
    pay: [['Reference #', 'text'], ['PO #', 'text'], ['Account #', 'text'], ['Due date', 'date'], ['Approved', 'check'], ['Shipping', 'choice', 'Ground,Express,Pickup']],
    memo: [['Reason', 'choice', 'Damaged,Missing,Wrong item,Price difference,Return'], ['Reference #', 'text'], ['Expires', 'date'], ['Applied to invoice', 'text']],
    note: [['Date', 'date'], ['Contact', 'text'], ['Phone', 'phone'], ['Priority', 'choice', 'High,Medium,Low'], ['Follow up', 'check']],
  };
  function fInput(f, v, attr) {
    const a = `${attr}="${esc(f.k)}"`;
    if (f.type === 'long') return `<textarea ${a} data-mic rows="2">${esc(v ?? '')}</textarea>`;
    if (f.type === 'check') return `<label class="tog"><input type="checkbox" ${a} ${v === true || v === 'Yes' ? 'checked' : ''}> ${esc(f.label)}</label>`;
    if (f.type === 'choice') { const O = f.options || []; return `<select ${a}><option value=""></option>${O.map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}${v && !O.includes(v) ? `<option selected>${esc(v)}</option>` : ''}</select>`; }
    const t = f.type === 'date' ? 'type="date"' : f.type === 'amount' || f.type === 'number' ? 'inputmode="decimal"' : f.type === 'link' ? 'type="url" placeholder="https://…"' : f.type === 'phone' ? 'type="tel" inputmode="tel"' : 'data-mic';
    return `<input ${a} ${t} value="${esc(v ?? '')}" ${f.type === 'amount' ? 'placeholder="0.00"' : ''} autocomplete="off">`;
  }
  function fRead(el, f) {
    if (!el) return undefined;
    if (f.type === 'check') return el.checked ? true : undefined;
    let v = el.value.trim(); if (v === '') return undefined;
    if (f.type === 'amount' || f.type === 'number') { const x = num(v); if (x !== null) v = f.type === 'amount' ? round2(x) : x; }
    return v;
  }
  const fField = (f, v, attr, extra = '') => (f.type === 'check' ? `<div class="field fcheck">${fInput(f, v, attr)}${extra}</div>` : `<label class="field${f.type === 'long' ? ' wide' : ''}"><span>${esc(f.label)}${extra}</span>${fInput(f, v, attr)}</label>`);
  const cxForm = (area, r) => cxDefs(area).map((f) => fField(f, (r.cx || {})[f.k], 'data-cx')).join('');
  function cxRead(body, area, prev) {
    const out = { ...(prev || {}) };
    cxDefs(area).forEach((f) => { const v = fRead(body.querySelector(`[data-cx="${f.k}"]`), f); if (v === undefined) delete out[f.k]; else out[f.k] = v; });
    return out;
  }
  const cxLines = (area, r) => cxDefs(area).map((f) => vLine(f.label, valHtml(f, (r.cx || {})[f.k]))).join('');
  const cxRow = (area, r) => cxDefs(area).filter((f) => f.list).map((f) => { const t = fieldVal(f, (r.cx || {})[f.k]); return t ? `${esc(f.label)}: ${esc(t)}` : ''; }).filter(Boolean).join(' · ');
  const cxText = (r) => Object.values(r.cx || {}).map((v) => (v === true ? 'yes' : v)).join(' ');
  function bfApply(body, area) { bfHidden(area).forEach((k) => $$(`[data-bf="${k}"]`, body).forEach((el) => el.classList.add('bf-off'))); }
  // the Settings card
  function customFieldsCard() {
    const tab = ui.cfTab || 'todo';
    const tabs = [['todo', '✅ To do'], ['pay', '💵 Payments'], ['memo', '📄 Credit memos'], ['note', '📝 Notes']];
    return `<h3>🧩 Custom fields</h3><p class="muted small">Add your own boxes — they appear when you add or edit, in the read view, in search and in CSV downloads, on all your devices. Removing a field only hides it; what you typed is kept.</p>
      <div class="seg cf-tabs">${tabs.map(([k, l]) => `<button type="button" data-cf-tab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
      <h4 class="nh">${tab === 'note' ? 'Fields every note gets (in every title)' : 'Your fields'}</h4><div data-cf-editor></div>
      ${tab !== 'note' ? `<h4 class="nh">Built-in fields <span class="muted small">— untick the ones you never use to keep the form short</span></h4>
        <div class="cf-bi">${BUILTIN[tab].map(([k, l]) => `<label class="tog"><input type="checkbox" data-cf-bi="${k}" ${bfHidden(tab).includes(k) ? '' : 'checked'}> ${esc(l)}</label>`).join('')}</div>`
      : `<h4 class="nh">Each title’s own sections</h4>${nSecs().length ? `<div class="cf-titles">${nSecs().map((sc) => `<div class="mini"><span>${esc(sc.icon || '📝')}</span><span class="t">${esc(sc.name)} <small class="muted">· ${(sc.fields || []).length} section${(sc.fields || []).length === 1 ? '' : 's'}${(sc.cardFields || []).length ? ` · ${sc.cardFields.length} card info` : ''}</small></span><button type="button" class="btn btn-sm" data-nsec-edit="${esc(sc.id)}">✏️ Edit</button></div>`).join('')}</div>` : '<p class="muted small">No titles yet — make one in the Notes tab.</p>'}`}
      <div class="set-row" style="margin-top:12px"><button type="button" class="btn btn-primary" data-cf-save>Save ${esc(tabs.find((x) => x[0] === tab)[1].replace(/^\S+ /, ''))} fields</button><span class="muted small" data-cf-msg></span></div>`;
  }
  let cfGet = null;
  function paintCustomFields() {
    const el = $('#cfCard'); if (!el) return;
    el.innerHTML = customFieldsCard();
    const tab = ui.cfTab || 'todo';
    cfGet = fieldEditor(el.querySelector('[data-cf-editor]'), cxDefs(tab), CX_PRESETS[tab], { list: tab !== 'note', word: 'Field' });
  }
  function saveCustomFields() {
    const el = $('#cfCard'); if (!el || !cfGet) return;
    const tab = ui.cfTab || 'todo', defs = cfGet();
    const fields = { ...((D.cfg && D.cfg.fields) || {}), [tab]: defs };
    const patch = { fields };
    if (tab !== 'note') patch.hideBf = { ...((D.cfg && D.cfg.hideBf) || {}), [tab]: $$('[data-cf-bi]', el).filter((i) => !i.checked).map((i) => i.dataset.cfBi) };
    setCfg(patch); toast('Fields saved ✓', 'ok'); refresh(); paintCustomFields();
  }

  /* ---------- READ ALOUD: press and hold a card (list row, note card, title, or the read view) to hear its filled-in fields ---------- */
  const ttsOn = () => showCfg().tts !== false && 'speechSynthesis' in window;
  const sayClean = (t) => String(t || '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, ' ')
    .replace(/[−–]\s*\$/g, '$').replace(/#\s*(?=\w)/g, 'number ').replace(/\s#(?=[\s:.,]|$)/g, ' number').replace(/\s*·\s*/g, ', ').replace(/[○✓✎↺☆★▾▸›]/g, ' ')
    .replace(/\s+([.,:])/g, '$1').replace(/([.,:])(\s*[.,:])+/g, '$1').replace(/\s{2,}/g, ' ').trim();
  function domSpeech(root, opts = {}) {
    const parts = [];
    const walk = (n) => {
      if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) parts.push(t); return; }
      if (n.nodeType !== 1) return;
      if (n.matches('button:not(.linklike), .nacts, .nfoot, .nplus, .nchev, .ninfo .nact, img, script, style, select, input, textarea, .nsec-acts, .nsec-prev, .nprev, .ninfo-b, .ntot, .ncount, .nprev-more' + (opts.skip ? ', ' + opts.skip : ''))) return;
      if (n.matches('.nline')) { const l = n.querySelector('.nlab'), v = n.querySelector('.nval'); if (l && v) parts.push(`${l.textContent.trim()}: ${v.textContent.trim()}.`); return; }
      n.childNodes.forEach(walk);
      if (/^(P|DIV|H2|H3|H4|ARTICLE|LABEL|SUMMARY|B)$/.test(n.tagName)) parts.push('.');
    };
    walk(root);
    return sayClean(parts.join(' '));
  }
  function viewSpeech(kind, r) { const d = document.createElement('div'); d.innerHTML = viewBody(kind, r); return domSpeech(d, { skip: '.vcrumb' }); }
  // what a held element should say
  function speechFor(el) {
    if (el.matches('.vview')) return domSpeech(el);
    if (el.matches('.nsec > summary')) { const sec = el.closest('.nsec'); return sayClean((el.querySelector('h3') || {}).textContent + '. ' + $$('.ncard', sec).map((c) => domSpeech(c)).join(' ')); }
    if (el.matches('.ncard > summary')) return domSpeech(el.closest('.ncard'));
    const t = el.querySelector('[data-edit]'), p = el.querySelector('[data-pedit]'), n = el.matches('[data-nedit]') ? el : el.querySelector('[data-nedit]');
    if (el.matches('.nnote')) { const r = nById((el.querySelector('[data-nedit]') || {}).dataset.nedit); return r ? viewSpeech('note', r) : domSpeech(el); }
    if (t) { const r = D.todos.find((x) => x.id === t.dataset.edit); if (r) return viewSpeech('todo', r); }
    if (p) { const r = D.pays.find((x) => x.id === p.dataset.pedit); if (r) return viewSpeech(isMemo(r) ? 'memo' : 'pay', r); }
    if (n) { const r = nById(n.dataset.nedit); if (r) return viewSpeech('note', r); }
    return domSpeech(el);
  }
  let ttsBar = null;
  function ttsStop() { try { speechSynthesis.cancel(); } catch (_) { /* ignore */ } if (ttsBar) { ttsBar.remove(); ttsBar = null; } $$('.tts-reading').forEach((x) => x.classList.remove('tts-reading')); }
  function ttsSpeak(text, el) {
    ttsStop(); if (!text) return;
    const u = new SpeechSynthesisUtterance(text);
    u.rate = +showCfg().ttsRate || 1; u.lang = navigator.language || 'en-US';
    const v = speechSynthesis.getVoices().find((x) => x.lang === u.lang && x.localService) || speechSynthesis.getVoices().find((x) => x.lang && x.lang.slice(0, 2) === u.lang.slice(0, 2));
    if (v) u.voice = v;
    u.onend = u.onerror = () => { if (ttsBar) { ttsBar.remove(); ttsBar = null; } if (el) el.classList.remove('tts-reading'); };
    if (el) el.classList.add('tts-reading');
    ttsBar = document.createElement('button'); ttsBar.type = 'button'; ttsBar.className = 'tts-bar'; ttsBar.innerHTML = '🔊 Reading aloud… <b>tap to stop</b>';
    ttsBar.onclick = (e) => { e.stopPropagation(); ttsStop(); };
    document.body.appendChild(ttsBar);
    speechSynthesis.speak(u);
  }
  const TTS_SEL = '.row, .mini, .nnote, .ncard > summary, .nsec > summary, .vview';
  function wireLongPress() {
    let timer = null, start = null, el = null, armed = false, swallow = false;
    const reset = () => { clearTimeout(timer); timer = null; if (el) el.classList.remove('tts-hold'); el = null; armed = false; };
    document.addEventListener('pointerdown', (e) => {
      if (!ttsOn() || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (e.target.closest('input, textarea, select, .tts-bar')) return;
      const t = e.target.closest(TTS_SEL); if (!t) return;
      if (t.closest('#modal') && !t.closest('.vview')) return; // editing — no reading
      if (!t.matches('.vview, .nnote, .ncard > summary, .nsec > summary') && !t.querySelector('[data-edit], [data-pedit], [data-nedit]') && !t.matches('[data-nedit]')) return;
      el = t; start = [e.clientX, e.clientY];
      timer = setTimeout(() => { armed = true; if (el) el.classList.add('tts-hold'); if (navigator.vibrate) navigator.vibrate(15); }, 550);
    }, true);
    document.addEventListener('pointermove', (e) => { if (timer && start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 12) reset(); }, true);
    document.addEventListener('pointercancel', () => { if (armed && el) { swallow = true; ttsSpeak(speechFor(el), el); } reset(); }, true);
    document.addEventListener('pointerup', () => { if (armed && el) { swallow = true; ttsSpeak(speechFor(el), el); } reset(); }, true);
    // the tap that ends a long press must not also open or tick anything
    document.addEventListener('click', (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } }, true);
    document.addEventListener('contextmenu', (e) => { if (ttsOn() && (armed || timer) && e.target.closest(TTS_SEL)) e.preventDefault(); }, true);
    window.addEventListener('scroll', () => { if (timer) reset(); }, { passive: true, capture: true });
    if ('speechSynthesis' in window) speechSynthesis.getVoices(); // warm up the voice list
  }

  /* ---------- DONE TAB: every finished reminder (with its pictures and documents), newest first ---------- */
  function filteredDone(sc) {
    const q = (ui.dq || '').trim().toLowerCase(), R = ui.dRange || 'all';
    return D.todos.filter((r) => r.done).filter(inScope(sc))
      .filter((r) => R === 'all' || inRange(toISO(new Date(r.doneAt || r.updatedAt || Date.now())), R))
      .filter((r) => !q || [r.title, r.notes, r.cat, r.phone, r.address, cxText(r), ...(r.steps || []).map((x) => x.t), ...(r.photos || []).map((x) => (D.photos[x] || {}).name || '')].join(' ').toLowerCase().includes(q))
      .sort((a, b) => (b.doneAt || b.updatedAt || 0) - (a.doneAt || a.updatedAt || 0));
  }
  function doneColumn(sc, split) {
    const L = filteredDone(sc), months = {};
    L.forEach((r) => { const k = toISO(new Date(r.doneAt || r.updatedAt || Date.now())).slice(0, 7); (months[k] ||= []).push(r); });
    return `<div class="col">${split ? scopeHead(sc) : ''}
      ${L.length ? Object.entries(months).map(([ym, arr]) => `<div class="group g-done"><h4>${new Date(ym + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })} <i class="pill">${arr.length}</i></h4>${arr.map((r) => todoRow(r, !sc)).join('')}</div>`).join('')
        : `<div class="empty">${(ui.dq || '').trim() || (ui.dRange || 'all') !== 'all' ? 'Nothing finished matches.' : '☑️ Nothing finished yet.<br><small>When you tick ○ on a reminder, it moves here with its pictures and documents.</small>'}</div>`}</div>`;
  }
  function renderDone() {
    const box = $('#view-done'); if (!box) return;
    const a0 = document.activeElement, keep = a0 && box.contains(a0) && a0.matches('[data-dq]') ? { v: a0.value, p: a0.selectionStart } : null;
    const scopes = scopesFor(ui.dMode || 'all'), split = scopes.length > 1, sc1 = ui.dMode === 'business' || ui.dMode === 'personal' ? ui.dMode : null;
    const all = D.todos.filter((r) => r.done).filter(inScope(sc1)).length;
    box.innerHTML = `<div class="card" id="doneMain"><div class="tools">
        <p class="muted small" style="margin:0 0 8px">Finished reminders stay here — with their pictures and documents — until you clear them. Tick ✓ again to put one back on your To do list. (Repeating reminders don’t come here: ticking one moves it to its next date.)</p>
        <div class="addrow"><input type="search" data-mic placeholder="Search finished reminders, notes, file names…" value="${esc(ui.dq || '')}" data-dq aria-label="Search finished reminders"></div>
        <div class="filters">${seg('dMode', ui.dMode || 'all', MODES, 'modes')}</div>
        <div class="filters"><select data-sel="dRange" aria-label="When finished">${[['all', 'Any time'], ['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['lastyear', 'Last year']].map(([v, l]) => `<option value="${v}"${v === (ui.dRange || 'all') ? ' selected' : ''}>Finished: ${l}</option>`).join('')}</select>
          <span class="muted small">${all} finished</span>
          ${all ? '<button type="button" class="linklike small" data-clear-done="done">Clear finished…</button>' : ''}
          ${D.trash.some((t) => t.list === 'todos') ? '<button type="button" class="linklike small" data-go-trash>🗑 Recently deleted</button>' : ''}</div></div>
      <div class="${split ? 'split' : ''}">${scopes.map((sc) => doneColumn(sc, split)).join('')}</div></div>`;
    if (window.Voice) Voice.attach(box);
    if (keep) { const i = $('[data-dq]', box); i.value = keep.v; i.focus(); try { i.setSelectionRange(keep.p, keep.p); } catch (_) { /* ignore */ } }
  }

  /* ---------- CREDIT MEMOS (kept with payments, but never counted as payments) ---------- */
  function filteredMemos(sc) {
    const q = (ui.mq || '').trim().toLowerCase();
    return memoList().filter(inScope(sc)).filter((p) => (!ui.mDir || ui.mDir === 'all' || p.dir === ui.mDir) && (!ui.mStatus || ui.mStatus === 'all' || (p.status || 'open') === ui.mStatus) && inRange(p.date || '', ui.mRange || 'all')
      && (!q || [p.party, p.memo, p.memoNo, p.amount, p.cat, p.phone, p.address, cxText(p), ...invList(p)].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
  }
  function memoColumn(sc, split) {
    const L = filteredMemos(sc), got = L.filter((p) => p.dir === 'in'), gave = L.filter((p) => p.dir !== 'in'), op = (a) => a.filter((p) => p.status !== 'applied');
    const months = {}; L.forEach((p) => (months[(p.date || '').slice(0, 7)] ||= []).push(p));
    return `<div class="col">${split ? scopeHead(sc) : ''}
      <div class="totals${split ? ' narrow' : ''}">
        <div class="tot in"><span>Credits I received</span><b>${money(sum(got))}</b><em>${money(sum(op(got)))} still open</em></div>
        <div class="tot out"><span>Credits I issued</span><b>${money(sum(gave))}</b><em>${money(sum(op(gave)))} still open</em></div>
        <div class="tot"><span>Credit memos</span><b>${L.length}</b><em>${op(L).length} open · ${L.length - op(L).length} applied</em></div>
      </div>
      ${L.length ? Object.entries(months).map(([ym, arr]) => `<div class="group"><h4>${new Date(ym + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h4>${arr.map((p) => memoRow(p, !sc)).join('')}</div>`).join('')
        : '<div class="empty">No credit memos here for this period.</div>'}</div>`;
  }
  function renderMemos() {
    const box = $('#view-memo'); if (!box) return;
    const a0 = document.activeElement, keep = a0 && box.contains(a0) && a0.matches('[data-mq]') ? { v: a0.value, p: a0.selectionStart } : null;
    const scopes = scopesFor(ui.mMode || 'all'), split = scopes.length > 1, any = scopes.some((sc) => filteredMemos(sc).length);
    box.innerHTML = `<div class="card" id="memoMain"><div class="tools">
        <p class="muted small" style="margin:0 0 8px">Credit memos are kept apart from payments — they never change your payment totals or the year report totals.</p>
        <div class="addrow"><button class="btn btn-primary" type="button" data-new-memo="in">⬇ Credit I received…</button><button class="btn" type="button" data-new-memo="out">⬆ Credit I issued…</button>
          <input type="search" data-mic placeholder="Search name, memo #, invoice #" value="${esc(ui.mq || '')}" data-mq aria-label="Search credit memos"></div>
        <div class="filters">${seg('mMode', ui.mMode || 'all', MODES, 'modes')}</div>
        <div class="filters">
          <select data-sel="mRange" aria-label="Period">${[['all', 'All time'], ['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['lastyear', 'Last year']].map(([v, l]) => `<option value="${v}"${v === (ui.mRange || 'all') ? ' selected' : ''}>${l}</option>`).join('')}</select>
          ${seg('mDir', ui.mDir || 'all', [['all', 'Both'], ['in', 'Received'], ['out', 'Issued']])}
          ${seg('mStatus', ui.mStatus || 'all', [['all', 'Any'], ['open', '○ Open'], ['applied', '✓ Applied']])}
          ${any ? '<button type="button" class="linklike small" data-mcsv>⬇ Download CSV</button>' : ''}${D.trash.some((t) => t.list === 'pays' && isMemo(t.rec)) ? '<button type="button" class="linklike small" data-go-trash>🗑 Recently deleted</button>' : ''}
        </div></div>
      <div class="${split ? 'split' : ''}">${scopes.map((sc) => memoColumn(sc, split)).join('')}</div></div>`;
    if (window.Voice) Voice.attach(box);
    if (keep) { const i = $('[data-mq]', box); i.value = keep.v; i.focus(); try { i.setSelectionRange(keep.p, keep.p); } catch (_) { /* ignore */ } }
  }
  function memoCsv() {
    const scope = ui.mMode === 'business' || ui.mMode === 'personal' ? ui.mMode : null;
    const L = filteredMemos(scope), q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Date', 'Received/Issued', 'Credit memo #', 'Invoice(s)', 'Name', 'Amount', 'Status', 'For', 'Category', 'Memo', 'Photos', 'Phone', 'Address', ...cxDefs('memo').map((f) => f.label)]]
      .concat(L.map((p) => [p.date, p.dir === 'in' ? 'Received' : 'Issued', p.memoNo || '', invList(p).join(', '), p.party || '', +p.amount || 0, p.status === 'applied' ? 'Applied' : 'Open', (SCOPES[p.scope] || SCOPES.business)[1], p.cat || '', p.memo || '', (p.photos || []).length, p.phone || '', p.address || '', ...cxDefs('memo').map((f) => fieldVal(f, (p.cx || {})[f.k]))]));
    download(new Blob(['﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `Remember-All-credit-memos-${scope ? scope + '-' : ''}${today()}.csv`);
  }
  function csv() {
    const scope = ui.pMode === 'business' || ui.pMode === 'personal' ? ui.pMode : null;
    const L = filteredPays(scope), q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Date', 'Paid/Received', 'Method', 'Check #', 'Card', 'Invoice(s)', 'Name', 'Amount', 'For', 'Category', 'Memo', 'Photos', 'Phone', 'Address', ...cxDefs('pay').map((f) => f.label)]]
      .concat(L.map((p) => [p.date, p.dir === 'in' ? 'Received' : 'Paid', (METHODS[p.method] || METHODS.other)[1], p.checkNo || '', cardTxt(p), invList(p).join(', '), p.party || '', (p.dir === 'in' ? 1 : -1) * (+p.amount || 0), (SCOPES[p.scope] || SCOPES.business)[1], p.cat || '', p.memo || '', (p.photos || []).length, p.phone || '', p.address || '', ...cxDefs('pay').map((f) => fieldVal(f, (p.cx || {})[f.k]))]));
    download(new Blob(['﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `Remember-All-payments-${scope ? scope + '-' : ''}${today()}.csv`);
  }
  // keep the cursor in a search/add box while the list redraws
  function keepFocus(box) { const a = document.activeElement; return a && box.contains(a) && a.matches('[data-pq], #quickAdd input[name=q]') ? { sel: a.matches('[data-pq]') ? '[data-pq]' : '#quickAdd input[name=q]', v: a.value, p: a.selectionStart } : null; }
  function restoreFocus(box, k) { if (!k) return; const i = $(k.sel, box); if (!i) return; i.value = k.v; i.focus(); try { i.setSelectionRange(k.p, k.p); } catch (_) { /* ignore */ } }


  /* ---------- CALENDAR ---------- */
  // every day a reminder shows up on between from..to (repeats and date ranges included)
  function occurrences(r, from, to) {
    if (!r.due) return [];
    const len = Math.max(0, daysBetween(r.due, endOf(r))), out = [];
    const rep = r.repeat && r.repeat !== 'none' && !r.done;
    let s0 = r.due, n = 0;
    while (s0 <= to && n < 1200) {
      if (addDays(s0, len) >= from) for (let i = 0; i <= len; i++) { const d = addDays(s0, i); if (d >= from && d <= to) out.push({ d, first: i === 0, last: i === len }); }
      if (!rep) break;
      s0 = nextDue(s0, r.repeat); n++;
    }
    return out;
  }
  function calNav(dir) {
    const m = ui.calMonth || today().slice(0, 7);
    if (dir === 'today') { ui.calMonth = today().slice(0, 7); ui.calSel = today(); }
    else { const d = new Date(m + '-15T12:00:00'); d.setMonth(d.getMonth() + (dir === 'prev' ? -1 : 1)); ui.calMonth = toISO(d).slice(0, 7); }
    saveUi(); renderCal();
  }
  function renderCal() {
    const box = $('#view-cal'), td = today();
    const month = ui.calMonth || td.slice(0, 7), sel = ui.calSel || td;
    const first = new Date(month + '-01T12:00:00'), ws = layout().week, gridStart = gridStartOf(month, ws);
    const gridEnd = addDays(gridStart, 41);
    const sc = ui.cScope === 'business' || ui.cScope === 'personal' ? ui.cScope : null;
    const byDay = {};
    D.todos.filter(inScope(sc)).filter((r) => !r.done || ui.showDone).forEach((r) => occurrences(r, gridStart, gridEnd).forEach((o) => (byDay[o.d] ||= []).push({ r, o })));
    const holBy = {}; holsBetween(gridStart, gridEnd).forEach((h) => (holBy[h.d] ||= []).push(h));
    const gBy = {}; gDays(gridStart, gridEnd).forEach((x) => (gBy[x.d] ||= []).push(x));
    const paysBy = {};
    if (ui.calPays) realPays().filter(inScope(sc)).forEach((p) => { if (p.date >= gridStart && p.date <= gridEnd) (paysBy[p.date] ||= []).push(p); });
    const dows = dowNames(ws);
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const d = addDays(gridStart, i), items = (byDay[d] || []).sort((a, b) => String(a.r.time || '99').localeCompare(String(b.r.time || '99')));
      const ps = paysBy[d] || [], out = sum(ps.filter((p) => p.dir !== 'in')), inn = sum(ps.filter((p) => p.dir === 'in'));
      const cls = ['cday', d.slice(0, 7) !== month ? 'other' : '', d === td ? 'today' : '', d === sel ? 'sel' : '', d < td && items.some((x) => !x.r.done && bucket(x.r) === 'overdue') ? 'late' : ''].join(' ');
      cells += `<button type="button" class="${cls}" data-cal-day="${d}" aria-label="${esc(fmtDate(d, true))}${items.length ? ', ' + items.length + ' reminders' : ''}"><span class="cnum">${+d.slice(8)}</span>
        <span class="cchips">${(holBy[d] || []).map((h) => `<span class="cchip hol${h.day > 1 ? ' cont' : ''}${h.day < h.len ? ' more' : ''}" title="${esc(holName(h))}">${h.day === 1 || d === gridStart ? `${h.icon} ${esc(h.name)}` : '&nbsp;'}</span>`).join('')}${(gBy[d] || []).slice(0, 2).map((x) => `<span class="cchip gchip${x.first ? '' : ' cont'}${x.last ? '' : ' more'}" style="background:${esc(x.color)}" title="${esc(x.e.title)} (${esc(x.cal)})">${x.first || d === gridStart ? (x.e.time ? esc(fmtTime(x.e.time).replace(':00', '')) + ' ' : '') + esc(x.e.title) : '&nbsp;'}</span>`).join('')}${items.slice(0, Math.max(1, 3 - (holBy[d] || []).length - Math.min(2, (gBy[d] || []).length))).map(({ r, o }) => `<span class="cchip s-${r.scope === 'personal' ? 'personal' : 'business'}${r.done ? ' done' : ''}${o.first ? '' : ' cont'}${o.last ? '' : ' more'}">${o.first || d === gridStart ? esc(showTitle(r)) : '&nbsp;'}</span>`).join('')}${(() => { const shown = Math.min(2, (gBy[d] || []).length) + Math.min(items.length, Math.max(1, 3 - (holBy[d] || []).length - Math.min(2, (gBy[d] || []).length))), all = items.length + (gBy[d] || []).length; return all > shown ? `<span class="cplus">+${all - shown}</span>` : ''; })()}</span>
        ${ps.length ? `<span class="cpay">${out ? `<i class="neg">−${money(out).replace('.00', '')}</i>` : ''}${inn ? `<i class="pos">+${money(inn).replace('.00', '')}</i>` : ''}</span>` : ''}</button>`;
    }
    const dayItems = (byDay[sel] || []).map((x) => x.r);
    const dayPays = D.pays.filter(inScope(sc)).filter((p) => p.date === sel);
    box.innerHTML = `<div class="card cal" id="calGrid">
      <div class="cal-head"><div class="cal-nav"><button type="button" class="btn btn-sm" data-cal-nav="prev" aria-label="Previous month">‹</button>
        <h3>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3><button type="button" class="btn btn-sm" data-cal-nav="next" aria-label="Next month">›</button>
        <button type="button" class="btn btn-sm" data-cal-nav="today">Today</button></div>
        <div class="filters">${seg('cScope', ui.cScope || 'all', [['all', 'All'], ['business', '💼 Business'], ['personal', '🏠 Personal']])}
          <label class="tog"><input type="checkbox" data-cal-pays ${ui.calPays ? 'checked' : ''}> 💵 Payments</label>
          <label class="tog"><input type="checkbox" data-show-done ${ui.showDone ? 'checked' : ''}> Done</label></div></div>
      <div class="cgrid">${dows.map((w) => `<span class="cdow">${esc(w)}</span>`).join('')}${cells}</div>
      <div class="cal-legend muted small"><span class="cchip s-business">💼 Business</span><span class="cchip s-personal">🏠 Personal</span>${holShow() ? '<span class="cchip hol">🎉 Holiday</span>' : ''}${gOn() && ((D.cfg || {}).gShow || []).length ? Object.entries(D.gcache.cals || {}).filter(([k]) => D.cfg.gShow.includes(k)).map(([, c]) => `<span class="cchip gchip" style="background:${esc(c.color)}">📅 ${esc(c.name)}</span>`).join('') : ''}</div></div>
      <div class="card" id="calDay"><div class="card-head"><h3>${esc(new Date(sel + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}</h3>
        <span class="set-row"><button type="button" class="btn btn-sm btn-primary" data-cal-add="todo">＋ Reminder</button><button type="button" class="btn btn-sm" data-cal-add="pay">＋ Payment</button></span></div>
        ${(holBy[sel] || []).map((h) => `<div class="mini ev"><span class="ev-i">${h.icon}</span><span class="t">${esc(holName(h))}${h.note && h.day === 1 ? `<small class="muted"> · ${esc(h.note)}</small>` : ''}</span><button type="button" class="btn btn-sm" data-hol-remind="${h.k}|${h.d}">＋ Remind me</button></div>`).join('')}
        ${(gBy[sel] || []).length ? `<div class="group"><h4>📅 Google Calendar</h4>${gBy[sel].map((x) => gRow(x)).join('')}</div>` : ''}
        ${dayItems.length ? dayItems.map((r) => todoRow(r, true)).join('') : (holBy[sel] ? '' : '<p class="muted small">No reminders on this day.</p>')}
        ${dayPays.length ? `<div class="group"><h4>💵 Payments</h4>${dayPays.map((p) => payRow(p, true)).join('')}</div>` : ''}</div>`;
  }


  /* ---------- SNOOZE ---------- */
  async function snoozeDialog(id) {
    const r = D.todos.find((x) => x.id === id); if (!r) return;
    const now = new Date(), hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const in1 = new Date(now.getTime() + 3600e3); in1.setMinutes(Math.ceil(in1.getMinutes() / 15) * 15, 0, 0);
    const nextDow = (dow) => { const d = new Date(today() + 'T12:00:00'); d.setDate(d.getDate() + (((dow - d.getDay() + 7) % 7) || 7)); return toISO(d); };
    const inMonth = (() => { const d = new Date(today() + 'T12:00:00'); d.setMonth(d.getMonth() + 1); return toISO(d); })();
    const choices = [['⏱️ In 1 hour', toISO(in1), hm(in1)], ...(now.getHours() < 17 ? [['🌆 This evening', today(), '18:00']] : []), ['🌅 Tomorrow morning', addDays(today(), 1), '09:00'],
      ['📆 In 3 days', addDays(today(), 3), r.time || ''], ['🛋️ This weekend', nextDow(6), r.time || ''], ['🗓️ Next Monday', nextDow(1), r.time || ''], ['➡️ In a month', inMonth, r.time || '']];
    const go = (c) => {
      const x = clone(r), len = x.end && x.due && x.end > x.due ? daysBetween(x.due, x.end) : 0;
      x.due = c[1]; x.time = c[2]; x.end = len ? addDays(c[1], len) : ''; upsert('todos', x);
      toast(`Snoozed to ${fmtDue(x)} ⏰`, 'ok', { label: 'Undo', fn: () => upsert('todos', r) });
    };
    const body = document.createElement('div');
    body.innerHTML = `<p class="muted">Move <b>${esc(showTitle(r))}</b> to:</p><div class="snooze">${choices.map((c, i) => `<button type="button" class="btn" data-sz="${i}">${c[0]} <span class="muted small">${esc(dayWord(c[1]))}${c[2] ? ' · ' + esc(fmtTime(c[2])) : ''}</span></button>`).join('')}</div>
      <label class="field" style="margin-top:10px"><span>Or pick a day</span><input type="date" id="szDate" value="${esc(r.due && r.due > today() ? r.due : addDays(today(), 1))}"></label>`;
    body.addEventListener('click', (e) => { const b = e.target.closest('[data-sz]'); if (!b) return; closeModal(null); go(choices[+b.dataset.sz]); });
    const day = await modal({ title: '⏰ Snooze', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Move to that day', cls: 'btn-primary', value: (b) => $('#szDate', b).value }] });
    if (day) go([null, day, r.time || '']);
  }

  /* ---------- SEARCH EVERYTHING ---------- */
  function searchDialog() {
    const body = document.createElement('div');
    body.innerHTML = `<input type="search" id="sq" data-mic placeholder="Search reminders, payments, credit memos, notes, files, invoice #…" autocomplete="off"><div class="sres" id="sres"></div>`;
    if (window.Voice) Voice.attach(body);
    const run = () => {
      const q = $('#sq', body).value.trim().toLowerCase(), box = $('#sres', body);
      if (!q) { box.innerHTML = '<p class="muted small">Type a word, a name, an amount or a check number.</p>'; return; }
      const words = q.split(/\s+/), hit = (txt) => words.every((w) => txt.toLowerCase().includes(w));
      const T = D.todos.filter((r) => hit([r.title, r.notes, r.phone, r.address, cxText(r), r.cat, (r.steps || []).map((x) => x.t).join(' '), r.bill && r.bill.party, r.due, fmtDue(r), r.special].join(' ')))
        .sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || String(a.due || '9').localeCompare(String(b.due || '9'))).slice(0, 25);
      const P = D.pays.filter((p) => hit([p.party, p.memo, p.cat, p.checkNo, '#' + p.checkNo, p.amount, money(p.amount), p.date, fmtDate(p.date || today(), true), (METHODS[p.method] || [])[1], p.cardBank, p.cardLast4, p.memoNo, p.phone, p.address, cxText(p), isMemo(p) ? 'credit memo' : '', ...invList(p)].join(' ')))
        .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 25);
      const N = D.notes.filter((n) => n.t === 'note' && hit([n.text, (nById(n.sec) || {}).name, (n.grp && nById(n.grp) || {}).name, ...Object.values(n.vals || {}), ...Object.values((n.grp && (nById(n.grp) || {}).info) || {})].join(' '))).slice(0, 25);
      const NC = D.notes.filter((r) => (r.t === 'grp' || r.t === 'sec') && hit([r.name, r.groupLabel, ...Object.values(r.info || {})].join(' '))).slice(0, 15);
      const owners = [...D.todos, ...D.pays, ...D.notes];
      const FL = Object.values(D.photos).filter((f) => f.file && hit(f.name || '')).map((f) => ({ f, o: owners.find((r) => (r.photos || []).includes(f.id)) })).filter((x) => x.o).slice(0, 15);
      const H = window.Joy ? holsBetween(today(), addDays(today(), 400)).filter((h) => h.day === 1 && hit(h.name)).slice(0, 4) : [];
      const G = gDays(addDays(today(), -31), addDays(today(), 400)).filter((x) => x.first && hit([x.e.title, x.e.loc, x.e.desc, x.cal].join(' '))).slice(0, 15);
      box.innerHTML = (T.length ? `<h4>🔮 Reminders</h4>${T.map((r) => `<button type="button" class="sitem" data-s-todo="${esc(r.id)}"><span>${r.done ? '✅' : r.special === 'birthday' ? '🎂' : '🔮'}</span><b>${esc(showTitle(r))}</b><em>${esc(fmtDue(r) || 'Anytime')}</em></button>`).join('')}` : '')
        + (P.length ? `<h4>💵 Payments</h4>${P.map((p) => `<button type="button" class="sitem" data-s-pay="${esc(p.id)}"><span>${isMemo(p) ? '📄' : (METHODS[p.method] || METHODS.other)[0]}</span><b>${p.dir === 'in' ? 'From' : 'To'} ${esc(p.party || '—')}${p.checkNo ? ' · #' + esc(p.checkNo) : ''}${cardTxt(p) ? ' · ' + esc(cardTxt(p)) : ''}</b><em>${esc(fmtDate(p.date, true))} · ${p.dir === 'in' ? '+' : '−'}${money(p.amount)}</em></button>`).join('')}` : '')
        + (N.length ? `<h4>📝 Notes</h4>${N.map((n) => `<button type="button" class="sitem" data-s-note="${esc(n.id)}"><span>📝</span><b>${esc(noteHead(n))}</b><em>${esc((nById(n.sec) || {}).name || '')}${n.grp && nById(n.grp) ? ' › ' + esc(nById(n.grp).name) : ''}</em></button>`).join('')}` : '')
        + (NC.length ? `<h4>🗂️ Note titles & cards</h4>${NC.map((r) => { const sec = r.t === 'sec' ? r : nById(r.sec); return `<button type="button" class="sitem" data-s-ncard="${esc(r.id)}"><span>${esc((sec && sec.icon) || '📝')}</span><b>${esc(r.name)}</b><em>${r.t === 'sec' ? 'Title' : esc((sec ? sec.name + ' · ' : '') + Object.values(r.info || {}).slice(0, 2).join(' · '))}</em></button>`; }).join('')}` : '')
        + (FL.length ? `<h4>📎 Attached files</h4>${FL.map(({ f, o }) => `<button type="button" class="sitem" data-s-file="${esc(f.id)}"><span>${fileIcon(f.name)}</span><b>${esc(f.name)}</b><em>${esc(o.t === 'note' ? 'Note · ' + noteHead(o) : o.party != null ? (isMemo(o) ? 'Credit memo · ' : 'Payment · ') + (o.party || '') : o.title || '')}</em></button>`).join('')}` : '')
        + (G.length ? `<h4>📅 Google Calendar</h4>${G.map((x) => `<button type="button" class="sitem" data-s-g="${esc(x.d)}"><span><i class="gdot" style="background:${esc(x.color)}"></i></span><b>${esc(x.e.title)}</b><em>${esc(fmtDate(x.d, true))}</em></button>`).join('')}` : '')
        + (H.length ? `<h4>🎉 Holidays</h4>${H.map((h) => `<div class="sitem"><span>${h.icon}</span><b>${esc(h.name)}</b><em>${esc(fmtDate(h.d, true))}</em></div>`).join('')}` : '')
        || '<p class="muted">Nothing found.</p>';
    };
    body.addEventListener('input', run);
    body.addEventListener('click', (e) => {
      const t = e.target.closest('[data-s-todo]'), p = e.target.closest('[data-s-pay]');
      if (t) { const r = D.todos.find((x) => x.id === t.dataset.sTodo); closeModal(null); setTimeout(() => openEntry('todo', r), 30); }
      if (p) { const r = D.pays.find((x) => x.id === p.dataset.sPay); closeModal(null); setTimeout(() => openEntry('pay', r), 30); }
      const nn = e.target.closest('[data-s-note]'); if (nn) { const r = nById(nn.dataset.sNote); closeModal(null); setTimeout(() => openEntry('note', r), 30); }
      const nc = e.target.closest('[data-s-ncard]'); if (nc) { const r = nById(nc.dataset.sNcard); closeModal(null); if (r) { const sid = r.t === 'sec' ? r.id : r.sec; delete nClosed()['s:' + sid]; if (r.t === 'grp') nOpenCards()['g:' + sid + ':' + r.id] = 1; saveUi(); show('notes'); setTimeout(() => { const el = document.querySelector(`[data-ncol="${r.t === 'grp' ? 'g:' + sid + ':' + r.id : 's:' + sid}"]`); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80); } }
      const fl = e.target.closest('[data-s-file]'); if (fl) { openFile(fl.dataset.sFile); }
      const g = e.target.closest('[data-s-g]'); if (g) { closeModal(null); ui.calSel = g.dataset.sG; ui.calMonth = g.dataset.sG.slice(0, 7); saveUi(); show(layout().hidden.includes('cal') ? 'home' : 'cal'); }
    });
    modal({ title: '🔍 Search everything', body, buttons: [{ label: 'Close', value: null, cls: 'btn-ghost' }] });
    run(); setTimeout(() => $('#sq', body).focus(), 60);
  }

  /* ---------- YEAR REPORT ---------- */
  function yearData(y, sc) {
    const L = realPays().filter((p) => (p.date || '').slice(0, 4) === String(y)).filter(inScope(sc)), M = memoList().filter((p) => (p.date || '').slice(0, 4) === String(y)).filter(inScope(sc));
    const out = L.filter((p) => p.dir !== 'in'), inn = L.filter((p) => p.dir === 'in');
    const group = (arr, key) => { const g = {}; arr.forEach((p) => { const k = key(p); g[k] = round2((g[k] || 0) + (+p.amount || 0)); }); return Object.entries(g).sort((a, b) => b[1] - a[1]); };
    const months = [...Array(12)].map((_, i) => { const m = `${y}-${pad(i + 1)}`, x = L.filter((p) => p.date.slice(0, 7) === m); return [new Date(y, i, 15).toLocaleDateString(undefined, { month: 'long' }), sum(x.filter((p) => p.dir !== 'in')), sum(x.filter((p) => p.dir === 'in'))]; });
    return { L, M, out, inn, paid: sum(out), got: sum(inn), byCatOut: group(out, (p) => p.cat || 'No category'), byCatIn: group(inn, (p) => p.cat || 'No category'),
      byMethod: group(out, (p) => (METHODS[p.method] || METHODS.other)[1]), byCard: group(out.filter((p) => p.method === 'card'), (p) => cardTxt(p) || 'Credit Card'), byScope: group(out, (p) => (SCOPES[p.scope] || SCOPES.business)[1]), months, checks: out.filter((p) => p.method === 'check').sort((a, b) => (+a.checkNo || 0) - (+b.checkNo || 0) || a.date.localeCompare(b.date)) };
  }
  function reportHTML(y, sc) {
    const R = yearData(y, sc), t = (rows, h) => `<table><thead><tr>${h.map((x, i) => `<th${i ? ' class="n"' : ''}>${x}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${h.length}" class="muted">Nothing</td></tr>`}</tbody></table>`;
    return `<div class="rep"><h2>${y} payments${sc ? ' — ' + SCOPES[sc][1] : ''}</h2><p class="muted small">Made with Remember-All on ${esc(new Date().toLocaleDateString())}</p>
      <div class="rep-tot"><div><span>Paid</span><b>${money(R.paid)}</b></div><div><span>Received</span><b>${money(R.got)}</b></div><div><span>Net</span><b>${money(round2(R.got - R.paid))}</b></div><div><span>Payments</span><b>${R.L.length}</b></div></div>
      <div class="rep-grid"><div><h3>Paid by category</h3>${t(R.byCatOut.map(([k, v]) => [esc(k), money(v)]), ['Category', 'Paid'])}</div>
      <div><h3>Received by category</h3>${t(R.byCatIn.map(([k, v]) => [esc(k), money(v)]), ['Category', 'Received'])}</div>
      <div><h3>Paid by method</h3>${t(R.byMethod.map(([k, v]) => [esc(k), money(v)]), ['Method', 'Paid'])}</div>
      ${R.byCard.length ? `<div><h3>Paid by credit card</h3>${t(R.byCard.map(([k, v]) => [esc(k), money(v)]), ['Card', 'Paid'])}</div>` : ''}
      ${sc ? '' : `<div><h3>Business / personal</h3>${t(R.byScope.map(([k, v]) => [esc(k), money(v)]), ['For', 'Paid'])}</div>`}</div>
      ${R.M.length ? `<h3>Credit memos (${R.M.length}) <span class="muted small">— not counted as payments</span></h3>${t(R.M.sort((a, b) => a.date.localeCompare(b.date)).map((p) => [esc(fmtDate(p.date, true)) + (p.memoNo ? ' · #' + esc(p.memoNo) : ''), esc((p.dir === 'in' ? 'From ' : 'To ') + (p.party || '—')), esc(invList(p).join(', ')), p.status === 'applied' ? 'Applied' : 'Open', money(p.amount)]), ['Credit memo', 'Who', 'Invoices', 'Status', 'Amount'])}` : ''}
      <h3>By month</h3>${t(R.months.filter((m) => m[1] || m[2]).map((m) => [m[0], money(m[1]), money(m[2]), money(round2(m[2] - m[1]))]), ['Month', 'Paid', 'Received', 'Net'])}
      <h3>Checks written (${R.checks.length})</h3>${t(R.checks.map((p) => [esc(p.checkNo ? '#' + p.checkNo : '—') + ' · ' + esc(fmtDate(p.date, true)), esc(p.party || ''), esc(p.cat || ''), money(p.amount)]), ['Check', 'To', 'Category', 'Amount'])}</div>`;
  }
  async function reportDialog() {
    const years = [...new Set([today().slice(0, 4), ...D.pays.map((p) => (p.date || '').slice(0, 4)).filter(Boolean)])].sort().reverse();
    let y = ui.repYear && years.includes(ui.repYear) ? ui.repYear : (new Date().getMonth() < 3 && years.includes(String(+today().slice(0, 4) - 1)) ? String(+today().slice(0, 4) - 1) : years[0]);
    let sc = null;
    const body = document.createElement('div');
    const paint = () => { body.innerHTML = `<div class="filters"><select id="repY">${years.map((x) => `<option${x === y ? ' selected' : ''}>${x}</option>`).join('')}</select>
      <div class="seg" id="repS"><button type="button" data-v="" class="${!sc ? 'on' : ''}">All</button><button type="button" data-v="business" class="${sc === 'business' ? 'on' : ''}">💼 Business</button><button type="button" data-v="personal" class="${sc === 'personal' ? 'on' : ''}">🏠 Personal</button></div>
      <button type="button" class="btn btn-sm" id="repPrint">🖨️ Print / save as PDF</button><button type="button" class="btn btn-sm" id="repCsv">⬇ Excel (CSV)</button></div>${reportHTML(y, sc)}`; };
    paint();
    body.addEventListener('change', (e) => { if (e.target.id === 'repY') { y = e.target.value; ui.repYear = y; saveUi(); paint(); } });
    body.addEventListener('click', (e) => {
      const b = e.target.closest('#repS button'); if (b) { sc = b.dataset.v || null; paint(); return; }
      if (e.target.closest('#repPrint')) {
        const w = window.open('', '_blank'); if (!w) { toast('Allow pop-ups to print the report.', 'err'); return; }
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Remember-All ${y} report</title><style>body{font:14px system-ui,Segoe UI,Arial;color:#222;margin:28px}h2{margin:0}h3{margin:18px 0 6px;font-size:15px}.muted{color:#777}.small{font-size:12px}table{width:100%;border-collapse:collapse;margin-bottom:6px}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid #ddd}.n{text-align:right}.rep-tot{display:flex;gap:24px;margin:14px 0}.rep-tot span{display:block;color:#777;font-size:12px}.rep-tot b{font-size:20px}.rep-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 24px}</style></head><body>${reportHTML(y, sc)}<script>setTimeout(()=>print(),300)<\/script></body></html>`);
        w.document.close(); return;
      }
      if (e.target.closest('#repCsv')) {
        const R = yearData(y, sc), q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`, rows = [[`Remember-All ${y} report${sc ? ' — ' + SCOPES[sc][1] : ''}`], [], ['Paid', R.paid], ['Received', R.got], ['Net', round2(R.got - R.paid)], [], ['Paid by category', 'Amount'], ...R.byCatOut, [], ['Received by category', 'Amount'], ...R.byCatIn, [], ['Paid by method', 'Amount'], ...R.byMethod, [], ...(R.byCard.length ? [['Paid by credit card', 'Amount'], ...R.byCard, []] : []), ['Month', 'Paid', 'Received', 'Net'], ...R.months.map((m) => [m[0], m[1], m[2], round2(m[2] - m[1])]), [],
          ['Date', 'Paid/Received', 'Method', 'Check #', 'Card', 'Name', 'Amount', 'For', 'Category', 'Memo'], ...R.L.sort((a, b) => a.date.localeCompare(b.date)).map((p) => [p.date, p.dir === 'in' ? 'Received' : 'Paid', (METHODS[p.method] || METHODS.other)[1], p.checkNo || '', cardTxt(p), p.party || '', (p.dir === 'in' ? 1 : -1) * (+p.amount || 0), (SCOPES[p.scope] || SCOPES.business)[1], p.cat || '', p.memo || ''])];
        download(new Blob(['﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `Remember-All-${y}-report${sc ? '-' + sc : ''}.csv`);
      }
    });
    await modal({ title: '📑 Year report', body, wide: true, buttons: [{ label: 'Close', value: null, cls: 'btn-primary' }] });
  }

  /* ---------- HOLIDAYS, BIRTHDAYS, ANIMATION ---------- */
  const holHidden = () => ((D.cfg && D.cfg.holHidden) || []);
  const holShow = () => !(D.cfg && D.cfg.holShow === false);
  // your own holidays + changes to the built-in ones live in the synced settings
  let holSig = '';
  function holConfigure() {
    if (!window.Joy) return;
    const c = D.cfg || {}, sig = JSON.stringify([c.holCustom, c.holEdits]);
    if (sig !== holSig) { holSig = sig; Joy.configure({ custom: c.holCustom || [], edits: c.holEdits || {} }); }
  }
  const holsBetween = (a, b) => { holConfigure(); return window.Joy && holShow() ? Joy.between(a, b, holHidden()) : []; };
  const holName = (h) => h.len > 1 ? `${h.name} — day ${h.day} of ${h.len}` : h.name;
  function startFx() {
    if (!window.Joy) return;
    holConfigure();
    const c = D.cfg || {};
    Joy.start($('.top'), { season: c.fxSeason !== false, holiday: c.fxHoliday !== false, hidden: holHidden() });
  }
  function eventsSoon(days = 60) {
    const to = addDays(today(), days), out = holsBetween(today(), to).filter((h) => h.day === 1 || h.d === today())
      .map((h) => ({ d: h.d, icon: h.icon, name: h.day === 1 ? h.name + (h.len > 1 ? ` (${h.len} days)` : '') : holName(h), note: h.day === 1 ? h.note : '', hol: h.k }));
    D.todos.filter((r) => r.special && !r.done && r.due).forEach((r) => occurrences(r, today(), to).forEach((o) => out.push({ d: o.d, icon: r.special === 'birthday' ? '🎂' : '💍', name: (() => { const y = r.born ? +o.d.slice(0, 4) - +r.born : 0; return r.special === 'birthday' ? `${r.title}’s birthday${y > 0 ? ` (turns ${y})` : ''}` : `${r.title} anniversary${y > 0 ? ` (${y} years)` : ''}`; })(), id: r.id })));
    return out.sort((a, b) => a.d.localeCompare(b.d));
  }
  function holidayCard() {
    holConfigure();
    const c = D.cfg || {}, hid = holHidden(), td = today();
    const sn = window.Joy ? Joy.season() : null, hd = window.Joy ? Joy.holiday(new Date(), hid) : null;
    const people = D.todos.filter((r) => r.special).sort((a, b) => String(a.due).localeCompare(String(b.due)));
    const list = window.Joy ? Joy.list.map((h) => ({ h, next: Joy.nextOf(h, td) })).sort((a, b) => (a.next || '9').localeCompare(b.next || '9')) : [];
    return `<h3>🎉 Holidays, birthdays & decorations</h3>
      <div class="set-row"><label class="tog"><input type="checkbox" data-cfg="holShow" ${holShow() ? 'checked' : ''}> Show holidays on the calendars and Home</label></div>
      <div class="set-row"><label class="tog"><input type="checkbox" data-cfg="fxSeason" ${c.fxSeason !== false ? 'checked' : ''}> Seasonal animation in the top bar${sn ? ` <span class="muted small">(now: ${esc(sn.name)})</span>` : ''}</label></div>
      <div class="set-row"><label class="tog"><input type="checkbox" data-cfg="fxHoliday" ${c.fxHoliday !== false ? 'checked' : ''}> Holiday decorations in the top bar${hd ? ` <span class="muted small">(now: ${esc(hd.name)})</span>` : ''}</label></div>
      <details class="more" ${ui.holOpen === false ? '' : 'open'} data-hol-details><summary>📅 My holidays — ${list.length - hid.length} shown of ${list.length} · add, change or remove</summary>
        <div class="set-row" style="margin-bottom:8px"><button type="button" class="btn btn-sm btn-primary" data-hol-edit="">＋ Add a holiday</button><span class="muted small">Untick to hide one; ✎ to rename it or change its icon or days.</span></div>
        <div class="hol-rows">${list.map(({ h, next }) => `<div class="hol-row${hid.includes(h.k) ? ' off' : ''}"><label class="tog"><input type="checkbox" data-hol="${h.k}" ${hid.includes(h.k) ? '' : 'checked'} aria-label="Show ${esc(h.name)}"></label>
          <span class="hol-i">${h.icon}</span><span class="hol-n">${esc(h.name)}${h.mine ? ' <em class="tag">yours</em>' : h.edited ? ' <em class="tag">changed</em>' : ''}<small class="muted">${next ? esc(fmtDate(next, true)) : 'no date set'}${(h.days || 1) > 1 ? ` · ${h.days} days` : ''}</small></span>
          <button type="button" class="ic" data-hol-edit="${h.k}" title="Change" aria-label="Change ${esc(h.name)}">✎</button>${h.mine ? `<button type="button" class="ic x" data-hol-del="${h.k}" title="Delete" aria-label="Delete ${esc(h.name)}">🗑</button>` : ''}</div>`).join('')}</div></details>
      <h4>Birthdays & anniversaries</h4>
      ${people.length ? people.map((r) => `<div class="mini"><span class="t" data-edit="${esc(r.id)}">${esc(showTitle(r))}</span><em>${esc(fmtDate(r.due))}</em></div>`).join('') : '<p class="muted small">None yet. They repeat every year and never go overdue.</p>'}
      <div class="set-row" style="margin-top:8px"><button type="button" class="btn btn-sm btn-primary" data-new-bday="birthday">🎂 Add a birthday</button><button type="button" class="btn btn-sm" data-new-bday="anniversary">💍 Add an anniversary</button></div>`;
  }
  const HOL_ICONS = ['🎉', '🎊', '🕎', '✡️', '🎄', '🎁', '🕯️', '🪔', '🌙', '🕌', '⛪', '✝️', '🧧', '🏮', '🎆', '🎃', '🦃', '💐', '💕', '🍀', '🌸', '🌼', '🎂', '🎭', '🏪', '⭐', '🌶️', '🪅', '🎖️', '📚', '🏖️'];
  async function holidayDialog(k) {
    holConfigure();
    const c = D.cfg || {}, custom = clone(c.holCustom || []), edits = clone(c.holEdits || {});
    const base = k ? Joy.list.find((x) => x.k === k) : null, builtin = base && !base.mine;
    const orig = builtin ? Joy.HOL.find((x) => x.k === k) : null;
    const mine = base && base.mine ? custom.find((x) => x.k === k) : null;
    const h = mine || { k: 'h_' + uid().slice(0, 8), name: '', icon: '🎉', days: 1, rule: { type: 'fixed', m: new Date().getMonth() + 1, d: new Date().getDate() }, fx: true, fxBefore: 3 };
    const cur = builtin ? { name: base.name, icon: base.icon, days: base.days || 1, fx: !!base.fx } : h;
    const r = h.rule || {};
    const months = [...Array(12)].map((_, i) => new Date(2026, i, 1).toLocaleDateString(undefined, { month: 'long' }));
    const days = dowNames(0, 'long');
    const o = (arr, v) => arr.map(([a, b]) => `<option value="${esc(a)}"${String(a) === String(v) ? ' selected' : ''}>${esc(b)}</option>`).join('');
    const CALS = [['hebrew', 'Jewish (Hebrew) calendar'], ['islamic-umalqura', 'Islamic calendar'], ['chinese', 'Chinese (lunar) calendar']];
    let dates = [...(r.type === 'dates' ? r.list || [] : [])];
    const body = document.createElement('div');
    body.innerHTML = `<div class="form-grid">
        <label class="field span-2"><span>Name *</span><input name="name" data-mic value="${esc(cur.name)}" placeholder="e.g. Hanukkah, Diwali, Shop anniversary"></label>
        <label class="field"><span>Icon</span><input name="icon" value="${esc(cur.icon)}" maxlength="8"></label>
        <label class="field"><span>How many days</span><input name="days" type="number" min="1" max="31" value="${esc(cur.days || 1)}"></label>
      </div>
      <div class="emoji-pick">${HOL_ICONS.map((e) => `<button type="button" data-emo="${e}">${e}</button>`).join('')}</div>
      ${builtin ? `<p class="muted small" style="margin-top:12px">📅 The date is worked out by the app each year (next: <b>${esc(fmtDate(Joy.nextOf(base, today()), true))}</b>)${base.note ? ' — ' + esc(base.note) : ''}. You can change its name, icon and length, or hide it.</p>`
        : `<div class="field" style="margin-top:12px"><span>When is it?</span><select name="type">${o([['fixed', 'Same date every year'], ['nth', 'A weekday in a month (like 2nd Sunday of May)'], ['cal', 'A date in another calendar (Jewish, Islamic, Chinese)'], ['dates', 'Only on dates I pick']], r.type || 'fixed')}</select></div>
        <div class="form-grid" data-t="fixed"><label class="field"><span>Month</span><select name="fm">${o(months.map((m, i) => [i + 1, m]), r.type === 'fixed' ? r.m : 1)}</select></label><label class="field"><span>Day</span><input name="fd" type="number" min="1" max="31" value="${esc(r.type === 'fixed' ? r.d : 1)}"></label></div>
        <div class="form-grid g3" data-t="nth"><label class="field"><span>Which</span><select name="nn">${o([[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [-1, 'Last']], r.type === 'nth' ? r.n : 1)}</select></label><label class="field"><span>Weekday</span><select name="nd">${o(days.map((d, i) => [i, d]), r.type === 'nth' ? r.dow : 0)}</select></label><label class="field"><span>Month</span><select name="nm">${o(months.map((m, i) => [i + 1, m]), r.type === 'nth' ? r.m : 1)}</select></label></div>
        <div class="form-grid g3" data-t="cal"><label class="field"><span>Calendar</span><select name="cc">${o(CALS, r.cal || 'hebrew')}</select></label><label class="field"><span>Month</span><select name="cm"></select></label><label class="field"><span>Day</span><input name="cd" type="number" min="1" max="30" value="${esc(r.day || 1)}"></label></div>
        <div data-t="dates"><div class="addrow"><input type="date" name="dd"><button type="button" class="btn btn-sm" data-date-add>＋ Add date</button></div><div class="date-chips"></div><p class="muted small">Add each year’s date (for holidays whose date the app can’t work out, like Diwali).</p></div>`}
      <div class="set-row" style="margin-top:8px"><label class="tog"><input type="checkbox" name="fx" ${cur.fx ? 'checked' : ''}> Decorate the top bar around it</label></div>
      <p class="preview muted" data-preview></p><p class="err small" data-err></p>`;
    const F = (n) => body.querySelector(`[name="${n}"]`);
    const fillCalMonths = () => { if (!F('cc')) return; const ms = Joy.calMonths(F('cc').value); F('cm').innerHTML = o(ms.map((m) => [m, m]), r.month || ms[0]); };
    const rule = () => {
      const t = F('type') ? F('type').value : '';
      if (t === 'fixed') return { type: t, m: +F('fm').value, d: +F('fd').value };
      if (t === 'nth') return { type: t, n: +F('nn').value, dow: +F('nd').value, m: +F('nm').value };
      if (t === 'cal') return { type: t, cal: F('cc').value, month: F('cm').value, day: +F('cd').value };
      if (t === 'dates') return { type: t, list: [...dates].sort() };
      return null;
    };
    const paint = () => {
      const t = F('type') ? F('type').value : '';
      $$('[data-t]', body).forEach((x) => x.classList.toggle('hidden', x.dataset.t !== t));
      const dc = body.querySelector('.date-chips'); if (dc) dc.innerHTML = dates.sort().map((d, i) => `<span class="cat-chip">${esc(fmtDate(d, true))} <button type="button" class="ic x" data-date-del="${i}" aria-label="Remove">✕</button></span>`).join('');
      // preview the next date
      let nx = '';
      if (builtin) nx = Joy.nextOf(base, today());
      else { const tmp = { rule: rule(), date: (y) => Joy.ruleDate(rule(), y) }; nx = Joy.nextOf(tmp, today()); }
      const n = Math.max(1, +F('days').value || 1);
      body.querySelector('[data-preview]').innerHTML = nx ? `Next: <b>${esc(fmtDate(nx, true))}</b>${n > 1 ? ` to ${esc(fmtDate(addDays(nx, n - 1), true))}` : ''}` : 'Next: <b>no date found</b> — check the date.';
    };
    fillCalMonths();
    body.addEventListener('change', (e) => { if (e.target.name === 'cc') fillCalMonths(); paint(); });
    body.addEventListener('input', paint);
    body.addEventListener('click', (e) => {
      const em = e.target.closest('[data-emo]'); if (em) { F('icon').value = em.dataset.emo; return; }
      if (e.target.closest('[data-date-add]')) { const v = F('dd').value; if (v && !dates.includes(v)) dates.push(v); F('dd').value = ''; paint(); return; }
      const dd = e.target.closest('[data-date-del]'); if (dd) { dates.splice(+dd.dataset.dateDel, 1); paint(); }
    });
    if (window.Voice) Voice.attach(body);
    paint();
    const buttons = [{ label: 'Cancel', value: null, cls: 'btn-ghost' }];
    if (builtin && edits[k]) buttons.push({ label: 'Back to original', value: 'reset', cls: '' });
    if (mine) buttons.push({ label: 'Delete', value: 'delete', cls: 'btn-danger' });
    buttons.push({ label: base ? 'Save' : 'Add holiday', cls: 'btn-primary', value: 'save', validate: (b) => {
      const er = b.querySelector('[data-err]'); er.textContent = '';
      if (!F('name').value.trim()) { F('name').focus(); return false; }
      if (!builtin) { const ru = rule(); if (ru.type === 'dates' && !ru.list.length) { er.textContent = 'Add at least one date.'; return false; } if (ru.type !== 'dates' && !Joy.nextOf({ rule: ru, date: (y) => Joy.ruleDate(ru, y) }, today())) { er.textContent = 'That date doesn’t exist — check the month and day.'; return false; } }
      return true;
    } });
    const res = await modal({ title: base ? `${cur.icon} Change holiday` : '🎉 Add a holiday', body, buttons });
    if (!res) return;
    if (res === 'reset') { delete edits[k]; setCfg({ holEdits: edits }); }
    else if (res === 'delete') { if (!(await confirmBox('Delete this holiday?', `“${esc(h.name)}” is removed from your calendars.`, 'Delete', true))) return; setCfg({ holCustom: custom.filter((x) => x.k !== k) }); }
    else if (builtin) {
      const e = {}; const nm = F('name').value.trim(), ic = F('icon').value.trim(), dy = Math.max(1, +F('days').value || 1);
      if (nm !== orig.name) e.name = nm; if (ic && ic !== orig.icon) e.icon = ic; if (dy !== (orig.days || 1)) e.days = dy; if (!F('fx').checked && orig.fx) e.fx = false;
      if (Object.keys(e).length) edits[k] = e; else delete edits[k];
      setCfg({ holEdits: edits });
    } else {
      const rec = { k: h.k, name: F('name').value.trim(), icon: F('icon').value.trim() || '🎉', days: Math.max(1, +F('days').value || 1), rule: rule(), fx: F('fx').checked, fxBefore: 3 };
      const i = custom.findIndex((x) => x.k === h.k); if (i >= 0) custom[i] = rec; else custom.push(rec);
      const hidden = holHidden().filter((x) => x !== rec.k);
      setCfg({ holCustom: custom, holHidden: hidden });
    }
    holSig = ''; holConfigure(); startFx(); ui.holOpen = true; saveUi(); refresh();
    toast(res === 'delete' ? 'Holiday deleted' : res === 'reset' ? 'Back to the original' : 'Holiday saved 🎉', 'ok');
  }


  function showCard() {
    const C = showCfg();
    const sel = (k, opts) => `<select data-show-cfg="${k}">${opts.map(([v, l]) => `<option value="${v}"${String(C[k]) === String(v) ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    const N = (extra = []) => [[0, 'All'], ...extra, [3, '3'], [5, '5'], [10, '10'], [20, '20'], [50, '50']];
    return `<h3>📋 What lists show</h3><p class="muted small">Choose how many items each list shows. When a list is cut short, tap “+N more” to see the rest. Shared with your other devices.</p>
      <div class="show-grid">
        <label class="field"><span>✅ Home · Coming up — how many</span>${sel('due', N())}</label>
        <label class="field"><span>✅ Home · Coming up — what to include</span>${sel('dueWhat', [['all', 'Everything not done (dated and anytime)'], ['dated', 'Only reminders with a date'], ['month', 'Overdue + the next 30 days'], ['week', 'Overdue + the next 7 days'], ['urgent', 'Only overdue and today']])}</label>
        <label class="field"><span>📅 Home · Mini calendar day list</span>${sel('mini', N())}</label>
        <label class="field"><span>💵 Home · Recent payments</span>${sel('pays', N([[6, '6']]))}</label>
        <label class="field"><span>🎉 Home · Holidays & birthdays — how many</span>${sel('events', N([[7, '7']]))}</label>
        <label class="field"><span>🎉 Home · Holidays & birthdays — how far ahead</span>${sel('evDays', [[30, '30 days'], [60, '60 days'], [90, '3 months'], [180, '6 months'], [366, '1 year']])}</label>
        <label class="field"><span>🔁 Payments · Bills to pay</span>${sel('bills', N([[8, '8']]))}</label>
        <label class="field"><span>📅 Home · Coming up — Google Calendar events</span>${sel('gDays', [[0, 'Don’t show'], [1, 'Today'], [3, 'Next 3 days'], [7, 'Next 7 days'], [14, 'Next 2 weeks'], [30, 'Next 30 days']])}</label>
        <label class="field"><span>👆 When I tap a reminder, payment, credit memo or note</span>${sel('tap', [['view', 'Show it first (✎ Edit to change it)'], ['edit', 'Open it for editing right away']])}</label>
        <label class="field tog show-tog"><input type="checkbox" data-show-cfg="tts" ${C.tts !== false ? 'checked' : ''}> 🔊 Press and hold a card to hear it read aloud</label>
        <label class="field"><span>🔊 Reading speed</span>${sel('ttsRate', [['0.8', 'Slower'], ['1', 'Normal'], ['1.2', 'Faster'], ['1.5', 'Fast']])}</label>
        <label class="field tog show-tog"><input type="checkbox" data-show-cfg="thumbs" ${C.thumbs ? 'checked' : ''}> 🖼️ Show check / receipt pictures in payment lists</label>
      </div>`;
  }
  function customizeCard() {
    const L = layout();
    const row = (list, k, label, icon, opts = {}) => `<div class="ord-row${opts.locked ? ' locked' : ''}" ${opts.locked ? '' : `draggable="true" data-drag="${list}" data-key="${k}"`}>
      <span class="ord-grip" aria-hidden="true">${opts.locked ? '🔒' : '⋮⋮'}</span><span class="ord-name">${icon} ${esc(label)}${opts.note ? ` <em class="muted small">${opts.note}</em>` : ''}</span>
      ${opts.locked ? '' : `<button type="button" class="btn btn-sm" data-ord="${list}" data-key="${k}" data-dir="-1" aria-label="Move ${esc(label)} up">▲</button><button type="button" class="btn btn-sm" data-ord="${list}" data-key="${k}" data-dir="1" aria-label="Move ${esc(label)} down">▼</button>`}
      ${opts.noHide ? '<span class="ord-show muted small">always on</span>' : opts.locked ? '' : `<label class="ord-show tog"><input type="checkbox" data-show="${list}" data-key="${k}" ${opts.shown ? 'checked' : ''}> Show</label>`}</div>`;
    return `<h3>🎨 Customize</h3><p class="muted small">Make Remember-All yours. These choices are shared with your other devices. Drag the rows (on a computer) or use ▲ ▼.</p>
      <div class="cust-grid"><div><h4>Tabs</h4><div class="ord" data-list="tabs">${row('tabs', 'home', 'Home', '🔮', { locked: true, note: 'always first' })}${L.tabs.map((t) => row('tabs', t, TABDEF[t][1], TABDEF[t][0], { shown: !L.hidden.includes(t), noHide: t === 'settings' })).join('')}</div></div>
      <div><h4>Home screen</h4><div class="ord" data-list="home">${L.home.map((k) => row('home', k, HOMEDEF[k][1], HOMEDEF[k][0], { shown: !L.homeHidden.includes(k) })).join('')}</div></div></div>
      <h4>Color</h4><div class="swatches">${Object.entries(ACCENTS).map(([k, a]) => `<button type="button" class="swatch${L.accent === k ? ' on' : ''}" data-accent="${k}" style="--c:${a[3]};--c2:${a[1]}" title="${a[0]}"><i></i>${a[0]}</button>`).join('')}</div>
      <div class="cust-grid"><div><h4>Glass ball on Home</h4>${seg('ball', L.ball, [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']], 'cust')}</div>
      <div><h4>Weeks start on</h4>${seg('week', String(L.week), [['0', dowNames(0, 'long')[0]], ['1', dowNames(1, 'long')[0]]], 'cust')}</div>
      <div><h4>Ball sounds <span class="muted small" style="text-transform:none">(this device only)</span></h4><div class="seg">${[['off', '🔇 Off'], ['quiet', '🔉 Quiet'], ['normal', '🔊 Normal']].map(([v, l]) => `<button type="button" data-snd="${v}" class="${(window.Sound ? Sound.level() : 'normal') === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div><h4>Text size <span class="muted small" style="text-transform:none">(this device only)</span></h4><div class="seg" data-zoom-seg>${[['s', 'Small'], ['m', 'Normal'], ['l', 'Large'], ['xl', 'Extra large']].map(([v, l]) => `<button type="button" data-zoom="${v}" class="${zoomKey() === v ? 'on' : ''}">${l}</button>`).join('')}</div></div></div>
      <h4>Sizes</h4><p class="muted small">Every box has a handle in its bottom-right corner ◢ — drag it to make the box taller or shorter (double-tap it to undo). On Home, ⇤⇥ in a box’s top corner switches it between half and full width.</p>
      <div class="set-row" style="margin-top:10px"><button type="button" class="btn btn-sm" data-sizes-reset>Reset all box sizes</button><button type="button" class="btn btn-sm" data-cust-reset>Reset to the original look</button></div>`;
  }
  function moveIn(list, key, dir, beforeKey) {
    const L = layout(), name = list === 'tabs' ? 'tabs' : 'home', arr = [...L[name]], i = arr.indexOf(key); if (i < 0) return;
    arr.splice(i, 1);
    if (beforeKey !== undefined) { let j = arr.indexOf(beforeKey); if (j < 0) j = arr.length; else if (L[name].indexOf(beforeKey) > i) j++; arr.splice(j, 0, key); }
    else arr.splice(Math.max(0, Math.min(arr.length, i + dir)), 0, key);
    setLayout({ [name]: arr });
  }

  /* ---------- SETTINGS ---------- */
  function renderSettings() {
    const box = $('#view-settings'), last = (() => { try { return localStorage.getItem('ra.lastBackup'); } catch (_) { return null; } })();
    box.innerHTML = `
      <div class="card set-card" id="custCard">${customizeCard()}</div>
      <div class="card set-card" id="showCard">${showCard()}</div>
      <div class="card set-card" id="cfCard"></div>
      <div class="card set-card" id="holCard">${holidayCard()}</div>
      <div class="card set-card" id="catCard"><h3>🏷️ Categories</h3><p class="muted small">Used for reminders and payments, and for the totals in Payments and the year report.</p>
        <div class="cat-edit">${cats().map((c, i) => `<span class="cat-e"><input value="${esc(c)}" data-cat-ren="${i}" aria-label="Category name"><button type="button" class="ic x" data-cat-del="${i}" title="Remove" aria-label="Remove ${esc(c)}">✕</button></span>`).join('')}</div>
        <div class="addrow" style="margin-top:8px"><input id="catNew" placeholder="New category" data-mic><button type="button" class="btn btn-sm" data-cat-add>＋ Add</button><button type="button" class="linklike small" data-cat-reset>Use the starter list</button></div></div>
      <div class="card set-card" id="trashCard">${trashCard()}</div>
      <div class="card set-card" id="snapCard"><h3>🕘 Snapshots</h3><p class="muted small">Loading…</p></div>
      <div class="card set-card" id="syncCard"></div>
      <div class="card set-card" id="gcalCard"></div>
      <div class="card set-card"><h3>🎤 Speaking</h3>
        <p class="muted">${window.Voice && Voice.supported ? 'Tap 🎤 next to a box to speak instead of typing, or <b>🎤 Say it</b> in a reminder or payment to fill the whole form from one sentence.' : 'Speech typing isn’t available in this browser — use Chrome, or the 🎤 on your phone’s keyboard.'}</p>
        <label class="field" style="max-width:280px"><span>Language I speak</span><select id="setLang">${[['en-US', 'English (US)'], ['es-US', 'Español (EE. UU.)'], ['es-MX', 'Español (México)'], ['en-GB', 'English (UK)']].map(([v, l]) => `<option value="${v}"${(localStorage.getItem('ra.voiceLang') || 'en-US') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <p class="muted small">Dates, amounts and check numbers are understood best in English; in Spanish the words are typed for you.</p></div>
      <div class="card set-card"><h3>💾 Backups</h3>
        <p class="muted">A backup is a file with all your reminders and payments. Keep one somewhere safe now and then (Google Drive, e-mail to yourself). ${last ? `Last backup on this device: ${esc(new Date(+last).toLocaleString())}.` : '<b>No backup yet on this device.</b>'}</p>
        <div class="set-row"><button class="btn btn-primary" type="button" id="btnBackup">⬇ Download backup</button><button class="btn" type="button" id="btnRestore">⬆ Restore from backup</button></div></div>
      <div class="card set-card"><h3>🔒 Security</h3>
        <p class="muted">Everything is encrypted with your Remember-All password — on this device and in the cloud. A forgotten password can’t be recovered, so keep it written down somewhere safe.</p>
        <h4>🔓 Opening the app on this device</h4>
        <div class="seg unlock-seg" id="unlockSeg"><button type="button" data-unlock="password">🔑 Password every time</button><button type="button" data-unlock="bio">👆 Fingerprint / face</button><button type="button" data-unlock="open">🔓 Stay open</button></div>
        <p class="muted small" id="unlockNote"></p>
        <label class="field" style="max-width:280px" id="autoLockField"><span>Lock automatically after</span><select id="setAutoLock">${[[0, 'Never'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour']].map(([v, l]) => `<option value="${v}"${+D.prefs.autoLock === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="set-row"><button class="btn" type="button" id="btnChangePw">Change password</button><button class="btn" type="button" data-lock>🔒 Lock now</button></div></div>
      <div class="card set-card"><h3>📲 Put it on your home screen</h3>
        <p><b>iPhone:</b> open this page in Safari → Share button → <b>Add to Home Screen</b>.<br><b>Android:</b> open it in Chrome → ⋮ menu → <b>Install app</b> (or Add to Home screen).<br><b>PC:</b> in Chrome or Edge, click the install icon at the right end of the address bar.</p></div>
      <div class="card set-card"><h3>🧹 Start over</h3><p class="muted">Moves every reminder and payment to Recently deleted${window.Sync && Sync.isOn() ? ' — on every synced device too' : ''}. You can bring them back for 30 days.</p><button class="btn btn-danger" type="button" id="btnWipe">Erase everything</button></div>
      <p class="muted small" style="text-align:center">Remember-All · version ${APP_VERSION}</p>`;
    if (window.Sync) Sync.renderCard($('#syncCard')); else $('#syncCard').remove();
    if (window.GCal) GCal.renderCard($('#gcalCard')); else $('#gcalCard').remove();
    $('#setLang').onchange = (e) => { try { localStorage.setItem('ra.voiceLang', e.target.value); } catch (_) { /* ignore */ } toast('Saved', 'ok'); };
    paintUnlock(); paintSnapshots(); paintCustomFields();
    $('#setAutoLock').onchange = (e) => { D.prefs.autoLock = +e.target.value; persist(); toast('Saved', 'ok'); };
    $('#btnBackup').onclick = backup;
    $('#btnRestore').onclick = restore;
    $('#btnChangePw').onclick = changePw;
    $('#btnWipe').onclick = async () => {
      if (!(await confirmBox('Erase everything?', `${D.todos.length} reminders and ${D.pays.length} payments will be deleted${window.Sync && Sync.isOn() ? ' from every synced device' : ''}. Download a backup first if you might want them back.`, 'Erase', true))) return;
      await takeSnapshot('before erasing everything');
      dropIds([...D.todos, ...D.pays].map((r) => r.id)); toast('Everything moved to Recently deleted (kept 30 days)', 'ok', { label: 'Undo', fn: undoLast });
    };
  }
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} day${Math.round(m / 1440) === 1 ? '' : 's'} ago`; };
  function trashCard() {
    const L = [...D.trash].sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    const label = (t) => t.list === 'notes' ? `📝 ${t.rec.t === 'sec' ? 'Title “' + esc(t.rec.name) + '”' : t.rec.t === 'grp' ? 'Button “' + esc(t.rec.name) + '”' : esc(noteHead(t.rec))}` : t.list === 'pays' ? `${isMemo(t.rec) ? '📄 Credit memo' : '💵'} ${t.rec.dir === 'in' ? 'From' : 'To'} ${esc(t.rec.party || '—')} · ${money(t.rec.amount)} · ${esc(fmtDate(t.rec.date || today(), true))}` : `${t.rec.done ? '✅' : '🔮'} ${esc(showTitle(t.rec))}${t.rec.due ? ' · ' + esc(fmtDate(t.rec.due, true)) : ''}`;
    return `<h3>🗑 Recently deleted</h3><p class="muted small">Deleted reminders and payments stay here for ${TRASH_DAYS} days on all your devices, then they’re gone for good.</p>
      ${L.length ? `<div class="set-row" style="margin-bottom:8px"><button type="button" class="btn btn-sm btn-primary" data-trash-all>↩ Restore all (${L.length})</button><button type="button" class="btn btn-sm btn-danger" data-trash-empty>Delete all for good</button></div>
        ${limited('trash', L, 20, (t) => `<div class="mini trash-row"><span class="t">${label(t)}</span><em>${esc(ago(t.deletedAt))}</em><button type="button" class="btn btn-sm" data-trash-restore="${esc(t.id)}">↩ Restore</button><button type="button" class="ic x" data-trash-purge="${esc(t.id)}" title="Delete for good" aria-label="Delete for good">✕</button></div>`)}`
        : '<p class="muted">Nothing here.</p>'}`;
  }
  async function paintSnapshots() {
    const el = $('#snapCard'); if (!el) return;
    const L = await listSnapshots();
    const why = (r) => r === 'daily' ? '📅 Daily' : r === 'manual' ? '📸 You took it' : '🛟 ' + r.replace(/^before /, 'Before ');
    el.innerHTML = `<h3>🕘 Snapshots</h3><p class="muted small">An encrypted copy of all your reminders and payments, kept on this device: one each day, one before anything risky (clearing, erasing, restoring), and any you take. The last ${SNAP_KEEP} are kept.</p>
      <div class="set-row" style="margin-bottom:8px"><button type="button" class="btn btn-sm btn-primary" data-snap-take>📸 Take a snapshot now</button></div>
      ${L.length ? limited('snaps', L, 8, (x) => `<div class="mini snap-row"><span class="t">${esc(new Date(x.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))} <small class="muted">· ${esc(why(x.reason))} · ${x.n[0]} reminders, ${x.n[1]} payments</small></span><button type="button" class="btn btn-sm" data-snap-restore="${esc(x.key)}">Restore…</button><button type="button" class="ic" data-snap-dl="${esc(x.key)}" title="Download as a backup file" aria-label="Download">⬇</button></div>`)
        : '<p class="muted">No snapshots yet — the first one is made automatically today.</p>'}`;
  }
  async function snapshotDialog(key) {
    const L = await listSnapshots(), x = L.find((y) => y.key === key); if (!x) return;
    const snap = await readSnapshot(key);
    const cur = new Set([...D.todos, ...D.pays].map((r) => r.id)), missing = [...snap.todos, ...snap.pays].filter((r) => !cur.has(r.id));
    const how = await modal({ title: '🕘 Restore a snapshot', body: `<p>Snapshot from <b>${esc(new Date(x.at).toLocaleString())}</b>: ${snap.todos.length} reminders and ${snap.pays.length} payments.</p>
      <p><b>Add what’s missing</b> brings back the ${missing.length} item${missing.length === 1 ? '' : 's'} that aren’t in your list now${missing.length ? ` (${missing.slice(0, 4).map((r) => '“' + esc(r.title || r.party || '') + '”').join(', ')}${missing.length > 4 ? '…' : ''})` : ''} and changes nothing else.</p>
      <p><b>Go back to it</b> makes your list exactly like the snapshot (anything newer goes to Recently deleted). A snapshot of now is taken first, so you can always come back.</p>`,
      buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: `Add what’s missing (${missing.length})`, value: 'merge', cls: 'btn-primary' }, { label: 'Go back to it', value: 'replace', cls: 'btn-danger' }] });
    if (!how) return;
    const n = await restoreSnapshot(key, how);
    toast(how === 'merge' ? `${n} item${n === 1 ? '' : 's'} brought back ✓` : 'Back to the snapshot ✓', 'ok'); paintSnapshots();
  }
  async function snapshotDownload(key) {
    const snap = await readSnapshot(key);
    download(new Blob([JSON.stringify({ app: 'Remember-All', version: 1, appVersion: APP_VERSION, exported: new Date(snap.at).toISOString(), todos: snap.todos, pays: snap.pays, notes: snap.notes || [] }, null, 1)], { type: 'application/json' }), `Remember-All-snapshot-${toISO(new Date(snap.at))}.json`);
  }
  const UNLOCK_NOTES = {
    password: 'You type your Remember-All password each time you open the app. Safest.',
    bio: 'Your fingerprint, face or this device’s own PIN opens the app. Your password still works if that fails.',
    open: 'No lock on this device: it opens straight to Home. Anyone who can unlock this phone or computer can open Remember-All — use it only on a device with its own screen lock.'
  };
  async function paintUnlock() {
    const seg = $('#unlockSeg'); if (!seg) return;
    const u = await unlockPref(), bio = await bioAvailable();
    $$('[data-unlock]', seg).forEach((b) => { b.classList.toggle('on', b.dataset.unlock === u.mode); if (b.dataset.unlock === 'bio') { b.disabled = !bio; b.title = bio ? '' : 'This device has no fingerprint/face unlock the browser can use'; } });
    $('#unlockNote').textContent = UNLOCK_NOTES[u.mode] + (bio ? '' : ' (Fingerprint / face isn’t available on this device or browser.)') + ' Each device chooses its own.';
    const al = $('#autoLockField'); if (al) al.classList.toggle('hidden', u.mode === 'open');
  }
  function backup() {
    const data = { app: 'Remember-All', version: 1, appVersion: APP_VERSION, exported: new Date().toISOString(), todos: D.todos, pays: D.pays, notes: D.notes };
    download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `Remember-All-backup-${today()}.json`);
    try { localStorage.setItem('ra.lastBackup', String(Date.now())); } catch (_) { /* ignore */ }
    toast('Backup downloaded', 'ok'); setTimeout(renderSettings, 50);
  }
  function restore() {
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json';
    i.onchange = async () => {
      const f = i.files && i.files[0]; if (!f) return;
      let data; try { data = JSON.parse(await f.text()); } catch (_) { toast('That file isn’t a Remember-All backup.', 'err'); return; }
      if (!data || data.app !== 'Remember-All' || !Array.isArray(data.todos) || !Array.isArray(data.pays)) { toast('That file isn’t a Remember-All backup.', 'err'); return; }
      data.notes = Array.isArray(data.notes) ? data.notes : [];
      const how = await modal({ title: 'Restore backup', body: `<p>The backup has <b>${data.todos.length}</b> reminders and <b>${data.pays.length}</b> payments${data.notes.length ? ` and <b>${data.notes.filter((r) => r.t === 'note').length}</b> notes` : ''}.</p><p><b>Add to my list</b> keeps what's here and adds anything missing. <b>Replace all</b> swaps your list for the backup.</p>`,
        buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Add to my list', value: 'merge', cls: '' }, { label: 'Replace all', value: 'replace', cls: 'btn-danger' }] });
      if (!how) return;
      const now = Date.now();
      await takeSnapshot('before restoring a backup');
      if (how === 'replace') {
        const keep = new Set([...data.todos, ...data.pays, ...data.notes].map((r) => r.id));
        toTrash([...D.todos, ...D.pays, ...D.notes].filter((r) => !keep.has(r.id)).map((r) => r.id));
        D.todos = data.todos.map((r) => ({ ...r, updatedAt: now })); D.pays = data.pays.map((r) => ({ ...r, updatedAt: now })); D.notes = data.notes.map((r) => ({ ...r, updatedAt: now }));
        [...D.todos, ...D.pays, ...D.notes].forEach((r) => { delete D.gone[r.id]; D.dirty[r.id] = 1; });
      } else LISTS.forEach((k) => {
        const have = new Map(D[k].map((r) => [r.id, r]));
        data[k].forEach((r) => { const h = have.get(r.id); if (!h || (r.updatedAt || 0) > (h.updatedAt || 0)) { have.set(r.id, { ...r, updatedAt: Math.max(now, (r.updatedAt || 0)) }); delete D.gone[r.id]; D.dirty[r.id] = 1; } });
        D[k] = [...have.values()];
      });
      const live = new Set([...D.todos, ...D.pays, ...D.notes].map((r) => r.id)); D.trash = D.trash.filter((t) => !live.has(t.id));
      persist(); refresh(); kick(); toast('Backup restored', 'ok', { label: 'Undo', fn: () => restoreSnapshotLatest() });
    };
    i.click();
  }
  async function changePw() {
    const synced = window.Sync && Sync.isOn();
    const body = `<label class="field"><span>Current password</span><input type="password" id="pwOld" autocomplete="current-password"></label>
      <label class="field"><span>New password</span><input type="password" id="pwNew" autocomplete="new-password"></label>
      <label class="field"><span>Type the new one again</span><input type="password" id="pwNew2" autocomplete="new-password"></label>
      ${synced ? '<p class="muted small">Your other devices will ask for the new password the next time they sync.</p>' : ''}<p class="err" id="pwErr"></p>`;
    const res = await modal({ title: 'Change password', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Change', cls: 'btn-primary',
      validate: async (b) => {
        const e = $('#pwErr', b), o = $('#pwOld', b).value, n = $('#pwNew', b).value;
        if (n.length < 4) { e.textContent = 'Use at least 4 characters.'; return false; }
        if (n !== $('#pwNew2', b).value) { e.textContent = 'The new passwords don’t match.'; return false; }
        try { await tryMeta(o, await kvGet('meta')); } catch (_) { e.textContent = 'The current password is wrong.'; return false; }
        const m = await makeMeta(n); await saving;
        const oldKey = KEY; KEY = m.key; await persistNow(); await kvSet('meta', m.meta); await resealPhotos(); await resealSnapshots(oldKey, KEY);
        if ((await unlockPref()).mode !== 'password') await kvSet('devkey', KEY);
        if (synced) await Sync.passwordChanged(m.meta);
        return true;
      } }] });
    if (res) toast('Password changed', 'ok');
  }

  // a gentle heads-up once a day when something is due
  function nudge() {
    const c = counts(), bits = [];
    if (c.overdue) bits.push(c.overdue + ' overdue'); if (c.today) bits.push(c.today + ' due today');
    // "remind me N days before"
    D.todos.filter((r) => !r.done && r.lead && r.due && r.due > today() && daysBetween(today(), r.due) <= r.lead).slice(0, 3).forEach((r) => { const n = daysBetween(today(), r.due); bits.push(`${showTitle(r)} ${n === 1 ? 'tomorrow' : 'in ' + n + ' days'}`); });
    eventsSoon(3).filter((e) => e.hol).slice(0, 2).forEach((e) => { const n = daysBetween(today(), e.d); bits.push(`${e.icon} ${e.name} ${n === 0 ? 'is today' : n === 1 ? 'is tomorrow' : 'in ' + n + ' days'}`); });
    if (!bits.length) return;
    try { if (localStorage.getItem('ra.nudge') === today()) return; localStorage.setItem('ra.nudge', today()); } catch (_) { return; }
    setTimeout(() => toast(`🔮 ${bits.join(' · ')}`, c.overdue ? 'err' : '', { label: 'Show me', fn: () => show(c.overdue || c.today ? 'todo' : 'home'), ms: 10000 }), 900);
  }


  /* =====================================================
     WHAT THE SYNC MODULE NEEDS (window.RA)
     ===================================================== */
  window.RA = {
    D, esc, toast, modal, closeModal, confirmBox, kvGet, kvSet, seal, open, tryMeta, persist, persistNow, refresh,
    key: () => KEY, setCfg, endOf, addDays, today, showTitle, money, uid, upsert, dropIds, undoLast, takeSnapshot,
    setGcache(o) {
      // keep the copy small enough to sync (cloud limit 1 MB): shorten notes, then drop them, then keep the events closest to today
      let ev = (o.events || []).slice(); const size = () => JSON.stringify(ev).length, LIM = 420000;
      if (size() > LIM) ev = ev.map((e) => ({ ...e, desc: (e.desc || '').slice(0, 80) }));
      if (size() > LIM) ev = ev.map((e) => ({ ...e, desc: '', link: '' }));
      if (size() > LIM) { const td = today(); ev.sort((a, b) => Math.abs(daysBetween(td, a.start)) - Math.abs(daysBetween(td, b.start))); while (ev.length && size() > LIM) ev = ev.slice(0, Math.floor(ev.length * 0.9)); ev.sort((a, b) => a.start.localeCompare(b.start)); }
      o = { ...o, events: ev };
      D.gcache = { ...o, id: 'gcache', updatedAt: Math.max(Date.now(), ((D.gcache || {}).updatedAt || 0) + 1) }; D.dirty.gcache = 1; persist(); refresh(); if (window.Sync) Sync.kick(); },
    // the cloud copy uses another password/salt: re-lock this device's data with that key
    async adoptMeta(key, meta) { await saving; const oldKey = KEY; KEY = key; await kvSet('meta', meta); await persistNow(); await resealPhotos(); if (oldKey) await resealSnapshots(oldKey, KEY); if ((await unlockPref()).mode !== 'password') await kvSet('devkey', KEY); },
    // a new device that joins from the cloud
    async startFromCloud(key, meta) { KEY = key; loadInto({}); await kvSet('meta', meta); await persistNow(); enterApp(false); },
    // put a record that came from the cloud into the lists (rec = null: deleted)
    applyRemote(id, kind, rec, u) {
      if (kind === 'cfg' || id === 'cfg') { if (rec) D.cfg = rec; return; }
      if (kind === 'gcache' || id === 'gcache') { if (rec) D.gcache = rec; return; }
      if (kind === 'photo' || (!rec && D.photos[id])) {
        if (rec) savePhoto(rec).catch(() => {}); else { delete D.photos[id]; kvDel('ph:' + id).catch(() => {}); D.gone[id] = Math.max(D.gone[id] || 0, u || Date.now()); }
        return;
      }
      if (kind === 'trash') {
        for (const k of LISTS) { const i = D[k].findIndex((x) => x.id === id); if (i >= 0) D[k].splice(i, 1); }
        D.trash = D.trash.filter((t) => t.id !== id); if (rec) D.trash.push(rec); delete D.gone[id]; return;
      }
      const list = kind === 'pay' ? 'pays' : kind === 'note' || (rec && NOTE_T.includes(rec.t)) ? 'notes' : 'todos';
      for (const k of LISTS) { const i = D[k].findIndex((x) => x.id === id); if (i >= 0 && (!rec || k !== list)) D[k].splice(i, 1); }
      D.trash = D.trash.filter((t) => t.id !== id);
      if (!rec) { D.gone[id] = Math.max(D.gone[id] || 0, u || Date.now()); return; }
      delete D.gone[id];
      const L = D[list], i = L.findIndex((x) => x.id === id); if (i >= 0) L[i] = rec; else L.push(rec);
    },
    findLocal(id) { if (id === 'cfg') return D.cfg ? { rec: D.cfg, kind: 'cfg' } : null; if (id === 'gcache') return D.gcache ? { rec: D.gcache, kind: 'gcache' } : null; if (D.photos[id]) return { rec: D.photos[id], kind: 'photo' }; for (const k of LISTS) { const kind = KIND[k]; const r = D[k].find((x) => x.id === id); if (r) return { rec: r, kind }; } const t = D.trash.find((x) => x.id === id); if (t) return { rec: t, kind: 'trash' }; return null; },
    APP_VERSION
  };

  /* =====================================================
     WIRING
     ===================================================== */
  document.addEventListener('DOMContentLoaded', () => {
    $$('.tab').forEach((t) => (t.onclick = () => show(t.dataset.view)));
    $('#btnLock').onclick = () => showLock(true);
    $('#syncPill').onclick = () => show('settings');
    $('#btnTheme').onclick = () => {
      const dark = (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) !== 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      try { localStorage.setItem('ra.theme', dark ? 'dark' : 'light'); } catch (_) { /* ignore */ }
    };
    $('#modalClose').onclick = () => closeModal(null);
    $('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(null); });
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-shake]')) { e.preventDefault(); e.target.click(); return; }
      if (KEY && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && $('#modal').classList.contains('hidden') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); undoLast(); return; }
      if (KEY && $('#modal').classList.contains('hidden') && ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)))) { e.preventDefault(); searchDialog(); return; }
      if ($('#modal').classList.contains('hidden')) return;
      if (e.key === 'Escape') closeModal(null);
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') { const p = $('#modalFoot .btn-primary'); if (p) { e.preventDefault(); p.click(); } }
    });
    document.addEventListener('click', (e) => {
      const t = e.target; let b;
      if (t.closest('#lock')) return;
      if ((b = t.closest('[data-done]'))) { toggleDone(b.dataset.done); return; }
      if ((b = t.closest('[data-del]'))) { const r = D.todos.find((x) => x.id === b.dataset.del); if (r) remove('todos', r, 'Reminder'); return; }
      if ((b = t.closest('[data-pdel]'))) { const r = D.pays.find((x) => x.id === b.dataset.pdel); if (r) remove('pays', r, isMemo(r) ? 'Credit memo' : 'Payment'); return; }
      if ((b = t.closest('[data-edit]'))) { openEntry('todo', D.todos.find((x) => x.id === b.dataset.edit)); return; }
      if ((b = t.closest('[data-pedit]'))) { openEntry('pay', D.pays.find((x) => x.id === b.dataset.pedit)); return; }
      if ((b = t.closest('[data-new-pay]'))) { payDialog(null, b.dataset.newPay === 'in' ? 'in' : 'out', ui.pMode === 'business' || ui.pMode === 'personal' ? ui.pMode : undefined); return; }
      if (t.closest('[data-new-todo]')) { todoDialog(null); return; }
      if ((b = t.closest('[data-star]'))) { const r = D.todos.find((x) => x.id === b.dataset.star); if (r) upsert('todos', { ...clone(r), star: !r.star }); return; }
      if ((b = t.closest('[data-snooze]'))) { snoozeDialog(b.dataset.snooze); return; }
      if ((b = t.closest('[data-photos]'))) { const r = D.pays.find((x) => x.id === b.dataset.photos) || D.notes.find((x) => x.id === b.dataset.photos) || D.todos.find((x) => x.id === b.dataset.photos); if (r) viewAtts((r.photos || []).filter((x) => D.photos[x])); return; }
      if ((b = t.closest('[data-att-file]'))) { openFile(b.dataset.attFile); return; }
      if (t.closest('[data-new-bill]')) { todoDialog(null, { bill: { amount: '', method: 'check', party: '' }, repeat: 'monthly', due: today(), lead: 3 }); return; }
      if ((b = t.closest('[data-new-bday]'))) { todoDialog(null, { special: b.dataset.newBday, scope: 'personal', lead: 3 }); return; }
      if ((b = t.closest('[data-hol-remind]'))) { const [k, d] = b.dataset.holRemind.split('|'), h = window.Joy && (holConfigure(), Joy.list.find((x) => x.k === k)); todoDialog(null, { title: h ? `${h.icon} ${h.name}` : 'Holiday', due: d, scope: 'personal', lead: 7, cat: 'Gifts' }); return; }
      if (t.closest('[data-report]')) { reportDialog(); return; }
      if (t.closest('[data-go-trash]')) { show('settings'); setTimeout(() => { const c = $('#trashCard'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80); return; }
      if ((b = t.closest('[data-trash-restore]'))) { restoreFromTrash([b.dataset.trashRestore]); toast('Restored ✓', 'ok', { label: 'Undo', fn: undoLast }); return; }
      if (t.closest('[data-trash-all]')) { const ids = D.trash.map((x) => x.id); restoreFromTrash(ids); toast(`${ids.length} restored ✓`, 'ok', { label: 'Undo', fn: undoLast }); return; }
      if ((b = t.closest('[data-trash-purge]'))) { const id = b.dataset.trashPurge; confirmBox('Delete for good?', 'This can’t be undone (a snapshot may still have it).', 'Delete for good', true).then((ok) => { if (ok) purge([id]); }); return; }
      if (t.closest('[data-trash-empty]')) { confirmBox('Delete everything here for good?', `${D.trash.length} item${D.trash.length === 1 ? '' : 's'} will be gone from all your devices. A snapshot is taken first.`, 'Delete for good', true).then(async (ok) => { if (!ok) return; await takeSnapshot('before emptying Recently deleted'); purge(D.trash.map((x) => x.id)); }); return; }
      if (t.closest('[data-snap-take]')) { takeSnapshot('manual').then(() => { toast('Snapshot saved 📸', 'ok'); paintSnapshots(); }); return; }
      if ((b = t.closest('[data-snap-restore]'))) { snapshotDialog(b.dataset.snapRestore); return; }
      if ((b = t.closest('[data-snap-dl]'))) { snapshotDownload(b.dataset.snapDl); return; }
      if (t.closest('#btnUndo')) { undoLast(); return; }
      if ((b = t.closest('[data-g-make]'))) { if ($('#rmbList')) closeModal(null); setTimeout(() => gMake(b.dataset.gMake), 30); return; }
      if ((b = t.closest('[data-expand]'))) { ui.expand = { ...(ui.expand || {}), [b.dataset.expand]: true }; saveUi(); refresh(); return; }
      if ((b = t.closest('[data-collapse]'))) { const x = { ...(ui.expand || {}) }; delete x[b.dataset.collapse]; ui.expand = x; saveUi(); refresh(); return; }
      if ((b = t.closest('[data-hol-edit]'))) { holidayDialog(b.dataset.holEdit || null); return; }
      if ((b = t.closest('[data-hol-del]'))) { const k = b.dataset.holDel, c = D.cfg || {}, h = (c.holCustom || []).find((x) => x.k === k); if (!h) return;
        confirmBox('Delete this holiday?', `“${esc(h.name)}” is removed from your calendars.`, 'Delete', true).then((ok) => { if (!ok) return; setCfg({ holCustom: (c.holCustom || []).filter((x) => x.k !== k) }); holSig = ''; startFx(); refresh(); toast('Holiday deleted', 'ok'); }); return; }
      if ((b = t.closest('[data-cat-pick]'))) { ui.pCat = b.dataset.catPick; saveUi(); refresh(); return; }
      if (t.closest('#btnSearch')) { searchDialog(); return; }
      if ((b = t.closest('[data-unlock]'))) {
        const m = b.dataset.unlock;
        (async () => {
          if (m === 'open' && !(await confirmBox('Stay open on this device?', 'Remember-All will open without a password on <b>this device only</b>. Anyone who can unlock this phone or computer will be able to see your reminders and payments. Your other devices aren’t affected.', 'Stay open'))) return;
          if (await setUnlockMode(m)) { stayOpen = m === 'open'; $('#btnLock').classList.toggle('hidden', stayOpen); toast(m === 'password' ? 'Password every time ✓' : m === 'bio' ? 'Fingerprint / face unlock is on ✓' : 'This device stays open ✓', 'ok'); }
          paintUnlock();
        })();
        return;
      }
      if ((b = t.closest('[data-snd]'))) { try { localStorage.setItem('ra.sound', b.dataset.snd); } catch (_) { /* ignore */ } $$('[data-snd]').forEach((x) => x.classList.toggle('on', x === b)); if (window.Sound && b.dataset.snd !== 'off') { Sound.shake(); setTimeout(Sound.whoosh, 650); } return; }
      if ((b = t.closest('[data-zoom]'))) { try { localStorage.setItem('ra.zoom', b.dataset.zoom); } catch (_) { /* ignore */ } applyZoom(); const h = $('#view-home'); if (h) delete h.dataset.sig; refresh(); return; }
      if ((b = t.closest('[data-cat-del]'))) { const L = [...cats()]; const name = L[+b.dataset.catDel]; confirmBox('Remove category?', `“${esc(name)}” is removed from the list. Reminders and payments that use it keep their label.`, 'Remove').then((ok) => { if (ok) { L.splice(+b.dataset.catDel, 1); setCfg({ cats: L }); renderSettings(); } }); return; }
      if (t.closest('[data-cat-add]')) { const i = $('#catNew'), v = i.value.trim(); if (v && !cats().includes(v)) { setCfg({ cats: [...cats(), v] }); renderSettings(); } return; }
      if (t.closest('[data-cat-reset]')) { setCfg({ cats: [...new Set([...DEF_CATS, ...cats()])] }); renderSettings(); return; }
      if (t.closest('[data-say-todo]')) { todoDialog(null, {}, true); return; }
      if (t.closest('[data-say-pay]')) { payDialog(null, 'out', undefined, undefined, true); return; }
      if ((b = t.closest('[data-cal-day]'))) { ui.calSel = b.dataset.calDay; saveUi(); renderCal(); const p = $('#calDay'); if (p && innerWidth < 760) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if ((b = t.closest('[data-cal-nav]'))) { calNav(b.dataset.calNav); return; }
      if ((b = t.closest('[data-cal-add]'))) { if (b.dataset.calAdd === 'pay') payDialog(null, 'out', undefined, ui.calSel); else todoDialog(null, { due: ui.calSel }); return; }
      if ((b = t.closest('[data-go]'))) { show(b.dataset.go); return; }
      if (t.closest('[data-csv]')) { csv(); return; }
      if (t.closest('[data-mcsv]')) { memoCsv(); return; }
      if ((b = t.closest('[data-cf-tab]'))) { ui.cfTab = b.dataset.cfTab; saveUi(); paintCustomFields(); return; }
      if (t.closest('[data-cf-save]')) { saveCustomFields(); return; }
      if (t.closest('[data-nsec-new]')) { sectionDialog(null); return; }
      if ((b = t.closest('[data-nsec-edit]'))) { e.preventDefault(); sectionDialog(nById(b.dataset.nsecEdit)); return; }
      if ((b = t.closest('[data-nnew]'))) { e.preventDefault(); noteDialog(null, b.dataset.nnew || undefined, b.dataset.grp || ''); return; }
      if ((b = t.closest('[data-nedit]'))) { if (b.classList.contains('nact')) { const r = nById(b.dataset.nedit); if (r) noteDialog(r); } else openEntry('note', nById(b.dataset.nedit)); return; }
      if ((b = t.closest('[data-nres]'))) { const r = nById(b.dataset.nres); if (r) upsert('notes', { ...clone(r), resolved: !r.resolved }); return; }
      if ((b = t.closest('[data-npin]'))) { const r = nById(b.dataset.npin); if (r) { upsert('notes', { ...clone(r), pin: !r.pin }); toast(r.pin ? 'Removed from Home' : 'Pinned to Home ★', 'ok'); } return; }
      if ((b = t.closest('[data-ndel]'))) { const r = nById(b.dataset.ndel); if (r) remove('notes', r, 'Note'); return; }
      if ((b = t.closest('[data-npick]'))) { ui.nPick = { ...(ui.nPick || {}), [b.dataset.npick]: b.dataset.v }; saveUi(); refresh(); return; }
      if ((b = t.closest('[data-ncard-edit]'))) { const g = nById(b.dataset.ncardEdit); if (g) cardDialog(g); return; }
      if ((b = t.closest('[data-nlink-open]'))) { const r = D.pays.find((x) => x.id === b.dataset.nlinkOpen); if (r) openEntry('pay', r); else toast('That payment was deleted.'); return; }
      if ((b = t.closest('[data-ngrp-add]'))) { e.preventDefault(); groupAddDialog(b.dataset.ngrpAdd); return; }
      if ((b = t.closest('[data-ncol-all]'))) { const O = nOpenCards(), C = nClosed(); nSecs().forEach((x) => { delete C['s:' + x.id]; [...nGrps(x.id).map((g) => g.id), ''].forEach((gid) => { if (b.dataset.ncolAll === '1') delete O['g:' + x.id + ':' + gid]; else O['g:' + x.id + ':' + gid] = 1; }); }); saveUi(); refresh(); return; }
      if ((b = t.closest('[data-new-memo]'))) { payDialog(null, b.dataset.newMemo === 'out' ? 'out' : 'in', ui.mMode === 'business' || ui.mMode === 'personal' ? ui.mMode : undefined, undefined, false, { type: 'memo', method: '', status: 'open' }); return; }
      if ((b = t.closest('[data-mstat]'))) { const r = D.pays.find((x) => x.id === b.dataset.mstat); if (r) { upsert('pays', { ...clone(r), status: r.status === 'applied' ? 'open' : 'applied' }); refresh(); } return; }
      if (t.closest('[data-lock]')) { showLock(true); return; }
      if ((b = t.closest('[data-shake]'))) {
        b.classList.remove('shake', 'flare'); void b.offsetWidth; b.classList.add('shake', 'flare');
        const o = Orb.mount(b, ballSize(), 'hot'); setTimeout(() => { o.mood = mood(); }, 1600);
        if (window.Sound) Sound.shake();
        setTimeout(() => { if (window.Sound) Sound.whoosh(); rememberDialog(); }, 650); return;
      }
      if ((b = t.closest('[data-wide]'))) { const L = layout(), w = new Set(L.homeWide || ['hero']); if (w.has(b.dataset.wide)) w.delete(b.dataset.wide); else w.add(b.dataset.wide); setLayout({ homeWide: [...w] }); return; }
      if (t.closest('[data-sizes-reset]')) { saveSizes({}); refresh(); toast('All sizes reset', 'ok'); return; }
      if (t.closest('[data-clear-done]')) {
        const mode = t.closest('[data-clear-done]').dataset.clearDone === 'done' ? ui.dMode : ui.tMode;
        const sc = mode === 'business' || mode === 'personal' ? mode : null;
        const done = (t.closest('[data-clear-done]').dataset.clearDone === 'done' ? filteredDone(sc) : D.todos.filter((r) => r.done).filter(inScope(sc)));
        confirmBox('Clear done reminders?', `${done.length} finished reminder${done.length === 1 ? '' : 's'} will move to Recently deleted (you can bring them back for 30 days).`, 'Clear', true).then((ok) => {
          if (!ok) return; takeSnapshot('before clearing done'); dropIds(done.map((r) => r.id)); toast(`${done.length} moved to Recently deleted`, 'ok', { label: 'Undo', fn: undoLast });
        });
        return;
      }
      if ((b = t.closest('.seg.cust[data-ui] button'))) { const k = b.closest('.seg').dataset.ui; setLayout({ [k]: k === 'week' ? +b.dataset.v : b.dataset.v }); return; }
      if ((b = t.closest('main .seg[data-ui] button'))) { ui[b.closest('.seg').dataset.ui] = b.dataset.v; saveUi(); refresh(); }
      if ((b = t.closest('[data-ord]'))) { moveIn(b.dataset.ord, b.dataset.key, +b.dataset.dir); return; }
      if ((b = t.closest('[data-accent]'))) { setLayout({ accent: b.dataset.accent }); return; }
      if (t.closest('[data-cust-reset]')) { confirmBox('Reset the look?', 'Tabs, Home sections, color and sizes go back to how they started. Your reminders and payments are not touched.', 'Reset').then((ok) => { if (ok) setLayout(clone(DEF_LAYOUT)); }); return; }
      if ((b = t.closest('[data-mini-day]'))) { ui.miniSel = b.dataset.miniDay; if (b.classList.contains('other')) ui.miniMonth = ui.miniSel.slice(0, 7); saveUi(); renderHome(); return; }
      if ((b = t.closest('[data-mini-nav]'))) { const m = ui.miniMonth || today().slice(0, 7); if (b.dataset.miniNav === 'today') { ui.miniMonth = today().slice(0, 7); ui.miniSel = today(); } else { const d = new Date(m + '-15T12:00:00'); d.setMonth(d.getMonth() + (b.dataset.miniNav === 'prev' ? -1 : 1)); ui.miniMonth = toISO(d).slice(0, 7); } saveUi(); renderHome(); return; }
      if (t.closest('[data-mini-add]')) { todoDialog(null, { due: ui.miniSel || today() }); return; }
      if (t.closest('[data-mini-open]')) { ui.calSel = ui.miniSel || today(); ui.calMonth = ui.calSel.slice(0, 7); saveUi(); show('cal'); return; }
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('[data-show-done]')) { ui.showDone = t.checked; saveUi(); refresh(); }
      if (t.matches('[data-nres-show]')) { ui.nResolved = t.checked; saveUi(); refresh(); return; }
      if (t.matches('[data-sel]')) { ui[t.dataset.sel] = t.value; saveUi(); refresh(); }
      if (t.matches('[data-cal-pays]')) { ui.calPays = t.checked; saveUi(); refresh(); }
      if (t.matches('[data-show-cfg]')) { const k = t.dataset.showCfg, v = t.type === 'checkbox' ? t.checked : /^\d+$/.test(t.value) ? +t.value : t.value; setLayout({ show: { ...showCfg(), [k]: v } }); toast('Saved', 'ok'); }
      if (t.matches('[data-step]')) { const [id, i] = t.dataset.step.split('|'), r = D.todos.find((x) => x.id === id); if (r) { const c = clone(r); c.steps[+i].done = t.checked; upsert('todos', c); if (c.steps.every((x) => x.done)) toast('All steps done — tick the reminder when you’re finished ✓', 'ok'); } }
      if (t.matches('[data-cfg]')) { setCfg({ [t.dataset.cfg]: t.checked }); startFx(); refresh(); }
      if (t.matches('[data-hol]')) { const set = new Set(holHidden()); if (t.checked) set.delete(t.dataset.hol); else set.add(t.dataset.hol); setCfg({ holHidden: [...set] }); startFx(); const row = t.closest('.hol-row'); if (row) row.classList.toggle('off', !t.checked); }
      if (t.matches('[data-cat-ren]')) { const L = [...cats()], v = t.value.trim(), old = L[+t.dataset.catRen]; if (v && v !== old && !L.includes(v)) { L[+t.dataset.catRen] = v; setCfg({ cats: L }); [...D.todos, ...D.pays].filter((r) => r.cat === old).forEach((r) => upsert(D.todos.includes(r) ? 'todos' : 'pays', { ...clone(r), cat: v })); toast('Renamed', 'ok'); } }
      if (t.matches('[data-show]')) {
        const L = layout(), name = t.dataset.show === 'tabs' ? 'hidden' : 'homeHidden', set = new Set(L[name]);
        if (t.checked) set.delete(t.dataset.key); else set.add(t.dataset.key);
        setLayout({ [name]: [...set] });
      }
    });
    let dragKey = null, dragList = null;
    document.addEventListener('dragstart', (e) => { const r = e.target.closest && e.target.closest('[data-drag]'); if (!r) return; dragKey = r.dataset.key; dragList = r.dataset.drag; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', dragKey); } catch (_) { /* ignore */ } });
    document.addEventListener('dragend', () => { $$('.dragging, .drop-before').forEach((x) => x.classList.remove('dragging', 'drop-before')); dragKey = null; });
    document.addEventListener('dragover', (e) => { const r = e.target.closest && e.target.closest('[data-drag]'); if (!dragKey || !r || r.dataset.drag !== dragList) return; e.preventDefault(); $$('.drop-before').forEach((x) => x.classList.remove('drop-before')); r.classList.add('drop-before'); });
    document.addEventListener('drop', (e) => {
      const r = e.target.closest && e.target.closest('[data-drag]'); if (!dragKey || !r || r.dataset.drag !== dragList) return; e.preventDefault();
      if (r.dataset.key !== dragKey) moveIn(dragList, dragKey, 0, r.dataset.key);
    });
    let lastW = innerWidth;
    addEventListener('resize', debounce(() => {
      if (Math.abs(innerWidth - lastW) < 40) return; // phone address bar hiding/showing only changes the height
      const before = lastW; lastW = innerWidth; if ((before < 640) === (innerWidth < 640)) return; // same phone/computer layout → nothing to rebuild
      const h = $('#view-home'); if (KEY && h) { delete h.dataset.sig; if (currentView() === 'home') renderHome(); }
    }, 300));
    wireLongPress();
    // a file dropped where there's no drop box mustn't make the browser leave the app
    ['dragover', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files') && !e.defaultPrevented) { e.preventDefault(); if (ev === 'drop') toast('Open a reminder, payment, credit memo or note and drop the file in its 📎 box.'); } }));
    document.addEventListener('toggle', (e) => { if (e.target.matches && e.target.matches('[data-hol-details]')) { ui.holOpen = e.target.open; saveUi(); } if (e.target.matches && e.target.matches('[data-done-box]')) { ui.doneOpen = e.target.open; saveUi(); } if (e.target.matches && e.target.matches('[data-ncol]')) { const k = e.target.dataset.ncol; if (k.startsWith('g:')) { const O = nOpenCards(); if (e.target.open) O[k] = 1; else delete O[k]; } else { const C = nClosed(); if (e.target.open) delete C[k]; else C[k] = 1; } saveUi(); } }, true);
    document.addEventListener('input', (e) => { if (e.target.matches('[data-pq]')) { ui.pq = e.target.value; saveUi(); refresh(); } if (e.target.matches('[data-mq]')) { ui.mq = e.target.value; saveUi(); refresh(); } if (e.target.matches('[data-nq]')) { ui.nq = e.target.value; saveUi(); refresh(); } if (e.target.matches('[data-dq]')) { ui.dq = e.target.value; saveUi(); refresh(); } });
    // the date changes at midnight — redraw if the app stays open
    let day = today(); setInterval(() => { if (today() !== day) { day = today(); refresh(); } }, 60000);
    showLock();
  });
})();
