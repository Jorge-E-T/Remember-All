/* =========================================================
   Cloud sync for Remember-All (Firebase Auth + Firestore).
   • Sign in once per device with your cloud e-mail/password.
   • Every reminder / payment is encrypted with your
     Remember-All password BEFORE it leaves the device, and
     stored as its own document:
        remember_users/<your uid>/records/<id>
        remember_users/<your uid>/meta/vault   (salt + check)
   • Newest change wins per record; deletions are kept as
     small "deleted" markers so they reach every device.
   ========================================================= */
(function (global) {
  'use strict';
  const RA = () => global.RA;
  const LIB = ['lib/firebase/firebase-app-compat.js', 'lib/firebase/firebase-auth-compat.js', 'lib/firebase/firebase-firestore-compat.js'];
  const cfg = global.FIREBASE_CONFIG;
  const mockUrl = (() => { try { return localStorage.getItem('ra.mockCloud') || ''; } catch (_) { return ''; } })();
  const configured = () => !!mockUrl || !!(cfg && cfg.apiKey && cfg.projectId && cfg.appId && !/PASTE_/.test(JSON.stringify(cfg)));

  function friendly(e) { const m = friendly0(e), c = e && e.code ? String(e.code) : ''; return c && !m.includes(c) ? `${m} (Firebase: ${c})` : m; }
  function friendly0(e) {
    const code = String((e && e.code) || ''), msg = (e && e.message) || String(e);
    if (/permission-denied|insufficient permissions/i.test(code + msg)) return 'The cloud refused. Add the Remember-All rule to your Firestore rules (step 2 of the setup).';
    if (/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/i.test(code)) return `Wrong cloud e-mail or password for the cloud project “${(cfg && cfg.projectId) || '?'}”. In Firebase → Security → Authentication → Users, check that this e-mail is listed (you can reset its password there).`;
    if (/too-many-requests/i.test(code)) return 'Too many tries. Wait a few minutes, or reset the cloud password.';
    if (/operation-not-allowed/i.test(code)) return 'E-mail/password sign-in is not turned on in Firebase (Authentication → Sign-in method).';
    if (/network-request-failed|unavailable/i.test(code)) return 'No internet connection. Try again when you’re online.';
    if (/unauthorized-domain|referer|api-key/i.test(code + msg)) return 'Firebase doesn’t allow this website yet. Add it under Authentication → Settings → Authorized domains.';
    if (/resource-exhausted|quota/i.test(code + msg)) return 'The free daily cloud limit was reached. Changes are kept here and sync later.';
    return msg.replace(/^Firebase:\s*/, '');
  }
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.async = false; s.onload = () => res(); s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  }

  /* ---------------- transport: Firebase ---------------- */
  function firebaseAdapter() {
    let auth, db, ready = null;
    const u = (x) => (x ? { uid: x.uid, email: String(x.email || '').toLowerCase() } : null);
    return {
      init() {
        return ready || (ready = (async () => {
          if (!global.firebase) for (const src of LIB) await loadScript(src);
          const fb = global.firebase; if (!fb.apps.length) fb.initializeApp(cfg);
          auth = fb.auth(); db = fb.firestore();
        })().catch((e) => { ready = null; throw e; }));
      },
      currentUser() { return new Promise((res) => { const off = auth.onAuthStateChanged((x) => { off(); res(u(x)); }); }); },
      async signIn(email, pw) { return u((await auth.signInWithEmailAndPassword(email, pw)).user); },
      signOut() { return auth.signOut(); },
      reset(email) { return auth.sendPasswordResetEmail(email); },
      async getDoc(path) { const s = await db.doc(path).get(); return s.exists ? s.data() : null; },
      setDoc(path, data) { return db.doc(path).set(data); },
      watchDoc(path, cb, err) { return db.doc(path).onSnapshot((s) => cb(s.exists ? s.data() : null), err); },
      watchColl(path, cb, err) {
        return db.collection(path).onSnapshot({ includeMetadataChanges: true }, (snap) => {
          cb(snap.docChanges().map((c) => ({ id: c.doc.id, data: c.type === 'removed' ? null : c.doc.data() })), { fromCache: snap.metadata.fromCache });
        }, err);
      },
      async commit(ops) {
        for (let i = 0; i < ops.length; i += 400) {
          const b = db.batch(); ops.slice(i, i + 400).forEach((o) => b.set(db.doc(o.path), o.data)); await b.commit();
        }
      }
    };
  }
  /* ---------------- transport: test double (only when localStorage ra.mockCloud is set) ---------------- */
  function mockAdapter() {
    const call = async (body) => { const r = await fetch(mockUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json(); if (j.error) { const e = new Error(j.error); e.code = j.error; throw e; } return j; };
    const who = () => { try { return JSON.parse(localStorage.getItem('ra.mockUser') || 'null'); } catch (_) { return null; } };
    const poll = (prefix, coll, cb) => { let since = 0, stop = false; const tick = async () => { if (stop) return; try { const j = await call({ op: 'list', prefix, coll, since }); since = j.seq; cb(j.changes, { fromCache: false }); } catch (_) { /* ignore */ } setTimeout(tick, 400); }; tick(); return () => { stop = true; }; };
    return {
      async init() {}, async currentUser() { return who(); },
      async signIn(email, pw) { if (pw !== 'cloudpw') { const e = new Error('bad'); e.code = 'auth/invalid-credential'; throw e; } const x = { uid: 'u_' + email.toLowerCase().replace(/\W/g, '_'), email: email.toLowerCase() }; localStorage.setItem('ra.mockUser', JSON.stringify(x)); return x; },
      async signOut() { localStorage.removeItem('ra.mockUser'); }, async reset() {},
      async getDoc(path) { return (await call({ op: 'get', path })).data; },
      async setDoc(path, data) { await call({ op: 'commit', ops: [{ path, data }] }); },
      watchDoc(path, cb) { let first = true; return poll(path, false, (ch) => { const c = ch.find((x) => x.path === path); if (c) cb(c.data); else if (first) cb(null); first = false; }); },
      watchColl(path, cb) { return poll(path + '/', true, (ch, m) => cb(ch.map((c) => ({ id: c.path.split('/').pop(), data: c.data })), m)); },
      async commit(ops) { await call({ op: 'commit', ops }); }
    };
  }
  const ad = configured() ? (mockUrl ? mockAdapter() : firebaseAdapter()) : null;

  /* ---------------- state ---------------- */
  let state = 'off', user = null, errMsg = '', lastSync = 0, cloudMeta = null;
  let unMeta = null, unRec = null, gen = 0, first = true, remoteU = {}, queue = Promise.resolve();
  let pushing = false, again = false, retryT = 0;
  const base = () => `remember_users/${user.uid}`;
  const metaPath = () => `${base()}/meta/vault`;
  const recPath = () => `${base()}/records`;
  const setState = (s, msg = '') => { state = s; errMsg = msg; paint(); };

  async function start() {
    stop(); const g = gen;
    if (!configured()) return setState('unavailable');
    const pref = await RA().kvGet('sync').catch(() => null);
    if (!pref || !pref.on) return setState('off');
    setState('connecting');
    try {
      await ad.init(); const u = await ad.currentUser(); if (g !== gen) return;
      if (!u) return setState('signedout');
      user = u; connect();
    } catch (e) { if (g === gen) setState('error', friendly(e)); }
  }
  function stop() {
    gen++; if (unMeta) unMeta(); if (unRec) unRec(); unMeta = unRec = null; first = true; remoteU = {}; clearTimeout(retryT);
    if (state !== 'unavailable') state = state === 'off' ? 'off' : 'idle';
  }
  function connect() {
    const g = gen;
    setState('connecting');
    unMeta = ad.watchDoc(metaPath(), (cm) => { queue = queue.then(() => onMeta(cm, g)).catch((e) => console.error(e)); }, (e) => { if (g === gen) setState('error', friendly(e)); });
  }
  async function onMeta(cm, g) {
    if (g !== gen || !RA().key()) return;
    const local = await RA().kvGet('meta');
    if (!cm) { // first device to sync: publish this device's salt + check (no password, no data)
      await ad.setDoc(metaPath(), { salt: local.salt, check: local.check, created: local.created || Date.now(), v: 1 });
      return;
    }
    if (cm.salt === local.salt) { cloudMeta = null; if (state === 'needpw') setState('connecting'); watchRecords(g); return; }
    // the cloud copy is locked with another password (changed on another device, or set up separately)
    cloudMeta = cm; if (unRec) { unRec(); unRec = null; } first = true; remoteU = {};
    setState('needpw');
  }
  function watchRecords(g) {
    if (unRec) return;
    first = true; remoteU = {};
    unRec = ad.watchColl(recPath(), (changes, m) => { queue = queue.then(() => onChanges(changes, m, g)).catch((e) => console.error(e)); }, (e) => { if (g === gen) setState('error', friendly(e)); });
  }
  async function onChanges(changes, m, g) {
    if (g !== gen || !RA().key()) return;
    const D = RA().D; let changed = false, bad = 0;
    for (const c of changes) {
      const data = c.data; if (!data) continue;
      remoteU[c.id] = data.u || 0;
      const loc = RA().findLocal(c.id), lu = loc ? (loc.rec.updatedAt || 0) : (D.gone[c.id] || 0);
      if ((data.u || 0) <= lu) continue; // this device has the same or a newer version
      if (data.d) { RA().applyRemote(c.id, null, null, data.u); delete D.dirty[c.id]; changed = true; continue; }
      try { const rec = await RA().open(RA().key(), data); RA().applyRemote(c.id, data.k, rec, data.u); delete D.dirty[c.id]; changed = true; } catch (_) { bad++; }
    }
    if (bad) console.warn('Remember-All sync: ' + bad + ' record(s) could not be opened with this password');
    if (changed) { RA().persist(); RA().refresh(); if (global.GCal) GCal.kick(); }
    if (first && !m.fromCache) {
      first = false;
      // anything this device has that the cloud doesn't (or has older) goes up
      [...D.todos, ...D.pays, ...(D.notes || []), ...Object.values(D.photos || {}), ...(D.cfg ? [D.cfg] : []), ...(D.gcache ? [D.gcache] : []), ...(D.trash || [])].forEach((r) => { if (!(r.id in remoteU) || (r.updatedAt || 0) > remoteU[r.id]) D.dirty[r.id] = 1; });
      Object.entries(D.gone).forEach(([id, t]) => { if (!(id in remoteU) || t > remoteU[id]) D.dirty[id] = 1; });
      // forget very old delete markers that the cloud already has
      const old = Date.now() - 120 * 86400000; Object.entries(D.gone).forEach(([id, t]) => { if (t < old && !D.dirty[id]) delete D.gone[id]; });
      setState('ok'); lastSync = Date.now(); RA().persist(); push();
    } else if (state === 'ok') { lastSync = Date.now(); paint(); }
  }
  // Firestore refuses a document over 1 MiB; keep well under it
  const MAX_DOC = 900000;
  let skipped = {}, failMsg = '';
  async function push() {
    if (state !== 'ok' || !RA().key()) return;
    if (pushing) { again = true; return; }
    const D = RA().D, ids = Object.keys(D.dirty); if (!ids.length) { if (errMsg) { errMsg = ''; paint(); } return; }
    pushing = true; again = false; const g = gen, key = RA().key(), stamps = {};
    const problems = [];
    try {
      // reminders and payments first, then settings, then photos and the Google events copy
      const rank = (id) => { const l = RA().findLocal(id); if (!l) return 0; return l.kind === 'todo' || l.kind === 'pay' || l.kind === 'note' || l.kind === 'trash' ? 0 : l.kind === 'cfg' ? 1 : l.kind === 'photo' ? 2 : 3; };
      ids.sort((x, y) => rank(x) - rank(y));
      const ops = [];
      for (const id of ids) {
        const loc = RA().findLocal(id); let data;
        if (loc) data = { k: loc.kind, u: loc.rec.updatedAt || Date.now(), d: 0, ...(await RA().seal(key, loc.rec)) };
        else if (D.gone[id]) data = { u: D.gone[id], d: 1 };
        else { delete D.dirty[id]; continue; }
        const size = JSON.stringify(data).length;
        if (size > MAX_DOC) { problems.push(`${loc ? ({ gcache: 'The Google events copy', photo: 'A photo' }[loc.kind] || 'One item') : 'One item'} is too big to sync (${Math.round(size / 1024)} KB)`); skipped[id] = data.u; continue; }
        stamps[id] = data.u; ops.push({ id, path: `${recPath()}/${id}`, data });
      }
      // small batches; if a batch is refused, send its items one by one so one bad item never blocks the rest
      const done = [];
      for (let i = 0; i < ops.length;) {
        let size = 0, j = i;
        while (j < ops.length && j - i < 100 && (j === i || size + (ops[j].data.ct || '').length < 3e6)) { size += (ops[j].data.ct || '').length; j++; }
        const chunk = ops.slice(i, j); i = j;
        try { await ad.commit(chunk.map(({ path, data }) => ({ path, data }))); done.push(...chunk); }
        catch (e) {
          if (/network|unavailable|offline|failed to fetch/i.test(String(e.code || '') + (e.message || ''))) throw e; // offline: try again later
          for (const o of chunk) { try { await ad.commit([{ path: o.path, data: o.data }]); done.push(o); } catch (e2) { problems.push(friendly(e2)); } }
        }
        if (g !== gen) return;
      }
      for (const o of done) {
        const u = stamps[o.id]; remoteU[o.id] = Math.max(remoteU[o.id] || 0, u);
        const loc = RA().findLocal(o.id), cur = loc ? loc.rec.updatedAt : D.gone[o.id];
        if (cur === u) delete D.dirty[o.id]; // changed again while uploading? then it stays for the next round
      }
      lastSync = Date.now(); RA().persist();
      failMsg = [...new Set(problems)].join(' · ');
      errMsg = ''; paint();
      if (problems.length) { clearTimeout(retryT); retryT = setTimeout(push, 60000); }
    } catch (e) {
      if (g === gen) { errMsg = friendly(e); paint(); clearTimeout(retryT); retryT = setTimeout(push, 30000); }
    } finally { pushing = false; }
    if (again) push();
  }
  let kickT = 0;
  const kick = () => { clearTimeout(kickT); kickT = setTimeout(push, 400); };

  /* ---------------- actions ---------------- */
  async function turnOn(email, pw) {
    await ad.init(); user = await ad.signIn(email.trim(), pw);
    await RA().kvSet('sync', { on: true, email: user.email });
    stop(); connect();
  }
  async function turnOff() {
    stop(); try { await ad.signOut(); } catch (_) { /* ignore */ }
    user = null; await RA().kvSet('sync', { on: false }); setState('off');
  }
  async function enterCloudPassword() {
    const cm = cloudMeta; if (!cm) return;
    const body = `<p>Your reminders in the cloud are locked with a different Remember-All password — it was probably changed on another device.</p>
      <p>Type the password you use on your other device. This device will switch to it.</p>
      <label class="field"><span>Remember-All password (from the other device)</span><input type="password" id="cpw" autocomplete="current-password"></label><p class="err" id="cpwErr"></p>`;
    let key = null;
    const ok = await RA().modal({ title: '☁️ Password changed', body, buttons: [{ label: 'Later', value: null, cls: 'btn-ghost' }, { label: 'Continue', cls: 'btn-primary', validate: async (b) => {
      try { key = await RA().tryMeta(b.querySelector('#cpw').value, cm); return true; } catch (_) { b.querySelector('#cpwErr').textContent = 'That isn’t the password used on the other device.'; return false; }
    } }] });
    if (!ok || !key) return;
    await RA().adoptMeta(key, cm); cloudMeta = null;
    RA().toast('Password updated — this device uses the new one now.', 'ok');
    stop(); connect();
  }
  async function passwordChanged(meta) {
    if (!user || !ad) return;
    const D = RA().D;
    stop();
    await ad.setDoc(metaPath(), { salt: meta.salt, check: meta.check, created: meta.created, v: 1 });
    [...D.todos, ...D.pays, ...(D.notes || []), ...Object.values(D.photos || {}), ...(D.cfg ? [D.cfg] : []), ...(D.gcache ? [D.gcache] : []), ...(D.trash || [])].forEach((r) => { D.dirty[r.id] = 1; }); Object.keys(D.gone).forEach((id) => { D.dirty[id] = 1; });
    await RA().persistNow(); connect();
  }
  // a brand-new device: sign in to the cloud and open the list that's already there
  async function joinFlow() {
    const body = `<p>Sign in with the same cloud account you used on your other device, then type your Remember-All password from that device.</p>
      <p class="muted small">⚠️ Type these yourself — don’t pick a saved password the phone offers.</p>
      <label class="field"><span>Cloud e-mail</span><input type="email" id="jEmail" name="ra-cloud-email" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <label class="field"><span>Cloud password</span><span class="pw-wrap"><input type="password" id="jCloud" name="ra-cloud-pw" autocomplete="new-password"><button type="button" class="pw-eye" data-eye="jCloud" aria-label="Show password" title="Show password">👁</button></span></label>
      <label class="field"><span>Remember-All password</span><input type="password" id="jApp" autocomplete="off"></label><p class="err" id="jErr"></p>`;
    let res = null;
    const ok = await RA().modal({ title: '☁️ Join from another device', body, buttons: [{ label: 'Cancel', value: null, cls: 'btn-ghost' }, { label: 'Join', cls: 'btn-primary', validate: async (b) => {
      const er = b.querySelector('#jErr'); er.textContent = '';
      try {
        await ad.init(); user = await ad.signIn(b.querySelector('#jEmail').value.trim(), b.querySelector('#jCloud').value);
        const cm = await ad.getDoc(metaPath());
        if (!cm) { er.textContent = 'There’s nothing in the cloud for this account yet. Turn on sync on your first device (Settings → Cloud sync) first.'; return false; }
        try { res = { key: await RA().tryMeta(b.querySelector('#jApp').value, cm), cm }; } catch (_) { er.textContent = 'That Remember-All password doesn’t match the one used on your other device.'; return false; }
        return true;
      } catch (e) { er.textContent = friendly(e); return false; }
    } }] });
    if (!ok || !res) return;
    await RA().kvSet('sync', { on: true, email: user.email });
    await RA().startFromCloud(res.key, res.cm);
    RA().toast('Joined! Your list is coming in from the cloud ☁️', 'ok');
  }

  /* ---------------- UI ---------------- */
  function pill() {
    const p = document.getElementById('syncPill'); if (!p) return;
    const map = { ok: ['☁️', 'Synced', 'ok'], connecting: ['☁️', 'Syncing…', 'busy'], idle: ['☁️', 'Syncing…', 'busy'], needpw: ['☁️', 'Needs password', 'bad'], error: ['☁️', 'Sync problem', 'bad'], signedout: ['☁️', 'Signed out', 'bad'] };
    const m = map[state];
    p.classList.toggle('hidden', !m);
    if (!m) return;
    const pend = Object.keys(RA().D.dirty || {}).length;
    p.className = 'sync-pill ' + (state === 'ok' && (errMsg || failMsg) ? 'bad' : state === 'ok' && pend ? 'busy' : m[2]);
    p.innerHTML = `${m[0]}<span>${state === 'ok' && errMsg ? 'Offline' : state === 'ok' && failMsg ? 'Sync problem' : state === 'ok' && pend ? 'Saving…' : m[1]}</span>`;
    p.title = errMsg || failMsg || (lastSync ? 'Last synced ' + new Date(lastSync).toLocaleTimeString() : '');
  }
  function paint() { pill(); const c = document.getElementById('syncCard'); if (c) renderCard(c); }
  function renderCard(el) {
    const esc = RA().esc;
    if (state === 'unavailable') { el.innerHTML = '<h3>☁️ Cloud sync</h3><p class="muted">Cloud sync isn’t set up yet. Follow SETUP.md parts 2–4: make your own Remember-All Firebase project and paste its settings into <b>firebase-config.js</b> on GitHub.</p>'; return; }
    if (state === 'off' || state === 'signedout') {
      el.innerHTML = `<h3>☁️ Cloud sync</h3>
        <p class="muted">Keep the same list on your PC and phone. Sign in with the cloud e-mail and password you made in your Remember-All Firebase project (setup part 3). Everything is encrypted with your Remember-All password before it leaves this device.</p>
        <p class="muted small">Cloud project: <b>${esc((cfg && cfg.projectId) || '—')}</b></p>
        ${state === 'signedout' ? '<p class="err">You were signed out. Sign in again to keep syncing.</p>' : ''}
        <p class="muted small">⚠️ Type these yourself — don’t pick a saved password the phone offers (it may be your Thriftaholics one, because both apps live on the same website).</p>
        <div class="form-grid"><label class="field"><span>Cloud e-mail</span><input type="email" id="sEmail" name="ra-cloud-email" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
        <label class="field"><span>Cloud password</span><span class="pw-wrap"><input type="password" id="sPw" name="ra-cloud-pw" autocomplete="new-password"><button type="button" class="pw-eye" data-eye="sPw" aria-label="Show password" title="Show password">👁</button></span></label></div>
        <p class="err" id="sErr"></p>
        <div class="set-row"><button class="btn btn-primary" type="button" id="sOn">Turn on sync</button><button class="linklike small" type="button" id="sReset">Forgot cloud password?</button></div>`;
      el.querySelector('#sOn').onclick = async (e) => {
        const b = e.currentTarget, er = el.querySelector('#sErr'); er.textContent = ''; b.disabled = true; b.textContent = 'Signing in…';
        try { await turnOn(el.querySelector('#sEmail').value, el.querySelector('#sPw').value); RA().toast('Cloud sync is on ☁️', 'ok'); }
        catch (x) { er.textContent = friendly(x); b.disabled = false; b.textContent = 'Turn on sync'; }
      };
      el.querySelector('#sReset').onclick = async () => {
        const em = el.querySelector('#sEmail').value.trim(), er = el.querySelector('#sErr');
        if (!em) { er.textContent = 'Type your cloud e-mail first.'; return; }
        try { await ad.init(); await ad.reset(em); RA().toast('Check your e-mail for a reset link.', 'ok'); } catch (x) { er.textContent = friendly(x); }
      };
      return;
    }
    const pend = Object.keys(RA().D.dirty || {}).length;
    const status = state === 'ok' ? (errMsg ? `⚠️ Can’t reach the cloud right now — ${pend} change${pend === 1 ? '' : 's'} waiting. (${esc(errMsg)})` : failMsg ? `⚠️ ${esc(failMsg)} — everything else is synced.` : pend ? `Saving ${pend} change${pend === 1 ? '' : 's'}…` : `✅ Up to date${lastSync ? ` · last synced ${new Date(lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}`)
      : state === 'needpw' ? '🔑 The cloud copy uses a different Remember-All password.'
        : state === 'error' ? `⚠️ ${esc(errMsg)}` : 'Connecting…';
    el.innerHTML = `<h3>☁️ Cloud sync</h3>
      <p>Signed in as <b>${esc((user && user.email) || '')}</b> <span class="muted small">· cloud project ${esc((cfg && cfg.projectId) || '—')}</span></p><p class="${state === 'error' || state === 'needpw' || errMsg || failMsg ? 'err' : 'muted'}">${status}</p>
      ${state === 'ok' ? '<div class="set-row"><button class="btn btn-sm" type="button" id="sNow">🔄 Sync now</button></div>' : ''}
      <div class="set-row">${state === 'needpw' ? '<button class="btn btn-primary" type="button" id="sPwFix">Enter password</button>' : ''}${state === 'error' ? '<button class="btn btn-primary" type="button" id="sRetry">Try again</button>' : ''}
        <button class="btn" type="button" id="sOff">Turn off sync on this device</button></div>
      <p class="muted small">On your other devices: open Remember-All, and on the first screen choose <b>“I already use Remember-All on another device”</b>.</p>`;
    const fx = el.querySelector('#sPwFix'); if (fx) fx.onclick = enterCloudPassword;
    const sn = el.querySelector('#sNow'); if (sn) sn.onclick = () => { stop(); connect(); RA().toast('Syncing…', 'ok'); };
    const rt = el.querySelector('#sRetry'); if (rt) rt.onclick = () => start();
    el.querySelector('#sOff').onclick = async () => { if (await RA().confirmBox('Turn off sync?', 'This device stops syncing. Your list stays here, and your other devices keep their copies.', 'Turn off')) turnOff(); };
  }

  global.Sync = {
    available: configured, start, stop, kick, renderCard, joinFlow, passwordChanged,
    isOn: () => !!user && !['off', 'signedout', 'unavailable'].includes(state),
    get state() { return state; }
  };
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-eye]'); if (!b) return; const i = document.getElementById(b.dataset.eye); if (!i) return; i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? '👁' : '🙈'; });
  addEventListener('online', () => { if (state === 'ok') push(); else if (state === 'error' && RA() && RA().key()) start(); });
})(window);
