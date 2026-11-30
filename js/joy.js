/* =========================================================
   Holidays + seasonal / holiday animation for Remember-All
   • Joy.between(from, to, hidden) → holidays in a date range
     (shown on the calendars and the Home "Holidays & birthdays").
   • Joy.start(bar, { season, holiday }) → snow / petals /
     sparkles / leaves and holiday decorations floating in the
     top bar. Turned off by "reduce motion" and in Settings.
   (Built from the same holiday code as Thriftaholics.)
   ========================================================= */
(function (global) {
  'use strict';
  const nthDow = (y, mo, dow, n) => { const d = new Date(y, mo - 1, 1); const add = (dow - d.getDay() + 7) % 7; return new Date(y, mo - 1, 1 + add + (n - 1) * 7); };
  const lastDow = (y, mo, dow) => { const d = new Date(y, mo, 0); return new Date(y, mo - 1, d.getDate() - ((d.getDay() - dow + 7) % 7)); };
  function easter(y) { // Anonymous Gregorian algorithm
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
      h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
      mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, mo - 1, da);
  }
  const thanks = (y) => nthDow(y, 11, 4, 4);
  // dates from other calendars (Jewish, Islamic, Chinese) using the phone's own calendar tables
  const calCache = {};
  function fromCal(y, cal, month, day) {
    const key = [y, cal, month, day].join('|'); if (key in calCache) return calCache[key] ? new Date(calCache[key]) : null;
    let found = null;
    try {
      const f = new Intl.DateTimeFormat('en-u-ca-' + cal, { month: 'long', day: 'numeric' });
      for (let d = new Date(y, 0, 1, 12); d.getFullYear() === y; d.setDate(d.getDate() + 1)) {
        const p = f.formatToParts(d), m = (p.find((x) => x.type === 'month') || {}).value, dd = +(p.find((x) => x.type === 'day') || {}).value;
        if (m === month && dd === +day) { found = new Date(d.getFullYear(), d.getMonth(), d.getDate()); break; }
      }
    } catch (_) { /* this browser doesn't know that calendar */ }
    if (!found && cal === 'hebrew' && month === 'Adar') found = fromCal(y, cal, 'Adar II', day);
    calCache[key] = found ? found.getTime() : 0; return found;
  }
  /** the month names of another calendar, in order (for the "add a holiday" form) */
  const CAL_MONTHS = {
    hebrew: ['Tishri', 'Heshvan', 'Kislev', 'Tevet', 'Shevat', 'Adar', 'Adar I', 'Adar II', 'Nisan', 'Iyar', 'Sivan', 'Tamuz', 'Av', 'Elul'],
    'islamic-umalqura': ['Muharram', 'Safar', 'Rabiʻ I', 'Rabiʻ II', 'Jumada I', 'Jumada II', 'Rajab', 'Shaʻban', 'Ramadan', 'Shawwal', 'Dhuʻl-Qiʻdah', 'Dhuʻl-Hijjah'],
    chinese: ['First Month', 'Second Month', 'Third Month', 'Fourth Month', 'Fifth Month', 'Sixth Month', 'Seventh Month', 'Eighth Month', 'Ninth Month', 'Tenth Month', 'Eleventh Month', 'Twelfth Month']
  };
  const calMonths = (cal) => CAL_MONTHS[cal] || [];
  const STARS = { icons: ['★', '★', '✦'], colors: ['#ffffff', '#ff6b6b', '#8fb8ff'] };
  // cal: shows on the calendars · fx: top-bar decorations (days before / after)
  const HOL = [
    { k: 'newyear', name: 'New Year’s Day', icon: '🎉', date: (y) => new Date(y, 0, 1), fx: { before: 0, after: 1, icons: ['🎉', '🎊', '✨', '🥂'] } },
    { k: 'reyes', name: 'Día de Reyes', icon: '👑', date: (y) => new Date(y, 0, 6), fx: { before: 1, after: 0, icons: ['👑', '⭐', '🎁'] } },
    { k: 'mlk', name: 'Martin Luther King Jr. Day', icon: '🕊️', date: (y) => nthDow(y, 1, 1, 3) },
    { k: 'valentine', name: 'Valentine’s Day', icon: '💕', date: (y) => new Date(y, 1, 14), fx: { before: 7, after: 0, icons: ['💕', '💖', '♥'], colors: ['#ff8fa3'] } },
    { k: 'presidents', name: 'Presidents’ Day', icon: '🏛️', date: (y) => nthDow(y, 2, 1, 3) },
    { k: 'stpat', name: 'St. Patrick’s Day', icon: '☘️', date: (y) => new Date(y, 2, 17), fx: { before: 4, after: 0, icons: ['☘️', '🍀'] } },
    { k: 'easter', name: 'Easter', icon: '🐣', date: easter, fx: { before: 6, after: 1, icons: ['🥚', '🐣', '🌷', '🐰'] } },
    { k: 'cinco', name: 'Cinco de Mayo', icon: '🪅', date: (y) => new Date(y, 4, 5), fx: { before: 1, after: 0, icons: ['🪅', '🌶️', '🎺', '🌵'] } },
    { k: 'mother', name: 'Mother’s Day', icon: '💐', date: (y) => nthDow(y, 5, 0, 2), fx: { before: 6, after: 0, icons: ['💐', '🌸', '💗'] } },
    { k: 'memorial', name: 'Memorial Day', icon: '🎖️', date: (y) => lastDow(y, 5, 1), fx: { before: 3, after: 0, ...STARS } },
    { k: 'father', name: 'Father’s Day', icon: '👔', date: (y) => nthDow(y, 6, 0, 3), fx: { before: 6, after: 0, icons: ['👔', '🧢', '⭐'] } },
    { k: 'juneteenth', name: 'Juneteenth', icon: '⭐', date: (y) => new Date(y, 5, 19) },
    { k: 'july4', name: 'Independence Day', icon: '🎆', date: (y) => new Date(y, 6, 4), fx: { before: 4, after: 1, icons: ['🎆', '🎇', '★', '★'], colors: STARS.colors } },
    { k: 'labor', name: 'Labor Day', icon: '🛠️', date: (y) => nthDow(y, 9, 1, 1), fx: { before: 2, after: 0, icons: ['🎒', '✏️', '📚'] } },
    { k: 'mexind', name: 'Mexican Independence Day', icon: '🎊', date: (y) => new Date(y, 8, 16), fx: { before: 1, after: 0, icons: ['🎊', '🌶️', '🎺'] } },
    { k: 'columbus', name: 'Columbus / Indigenous Peoples’ Day', icon: '🧭', date: (y) => nthDow(y, 10, 1, 2) },
    { k: 'halloween', name: 'Halloween', icon: '🎃', date: (y) => new Date(y, 9, 31), fx: { before: 10, after: 0, icons: ['🎃', '👻', '🦇', '🍬'] } },
    { k: 'muertos', name: 'Día de los Muertos', icon: '🌼', date: (y) => new Date(y, 10, 1), fx: { before: 0, after: 1, icons: ['🌼', '🕯️', '💀'] } },
    { k: 'veterans', name: 'Veterans Day', icon: '🎖️', date: (y) => new Date(y, 10, 11), fx: { before: 1, after: 0, ...STARS } },
    { k: 'thanks', name: 'Thanksgiving', icon: '🦃', date: thanks, fx: { before: 6, after: 0, icons: ['🦃', '🥧', '🌽'] } },
    { k: 'blackfriday', name: 'Black Friday', icon: '🛍️', date: (y) => { const t = thanks(y); return new Date(y, 10, t.getDate() + 1); }, fx: { before: 0, after: 3, icons: ['🛍️', '🏷️', '💸', '🛒'] } },
    { k: 'xmaseve', name: 'Christmas Eve', icon: '🕯️', date: (y) => new Date(y, 11, 24) },
    { k: 'christmas', name: 'Christmas', icon: '🎄', date: (y) => new Date(y, 11, 25), fx: { before: 14, after: 1, icons: ['🎄', '🎁', '⭐', '🔔'] } },
    { k: 'nye', name: 'New Year’s Eve', icon: '🥂', date: (y) => new Date(y, 11, 31), fx: { before: 4, after: 0, icons: ['🎉', '🎊', '✨', '🥂'] } },
    // holidays that follow other calendars (dates move every year) — they begin at sundown the evening before
    { k: 'hanukkah', name: 'Hanukkah', icon: '🕎', date: (y) => fromCal(y, 'hebrew', 'Kislev', 25), days: 8, note: 'begins at sundown the evening before', fx: { before: 3, after: 7, icons: ['🕎', '✡️', '✨', '🍩'], colors: ['#8fb8ff'] } },
    { k: 'roshhashanah', name: 'Rosh Hashanah', icon: '🍎', date: (y) => fromCal(y, 'hebrew', 'Tishri', 1), days: 2, note: 'begins at sundown the evening before', fx: { before: 2, after: 1, icons: ['🍎', '🍯', '✨'] } },
    { k: 'yomkippur', name: 'Yom Kippur', icon: '🕯️', date: (y) => fromCal(y, 'hebrew', 'Tishri', 10), note: 'begins at sundown the evening before' },
    { k: 'purim', name: 'Purim', icon: '🎭', date: (y) => fromCal(y, 'hebrew', 'Adar', 14), note: 'begins at sundown the evening before · 14 Adar (Adar II in leap years)', fx: { before: 2, after: 0, icons: ['🎭', '👑', '🍪'] } },
    { k: 'passover', name: 'Passover', icon: '🍷', date: (y) => fromCal(y, 'hebrew', 'Nisan', 15), days: 8, note: 'begins at sundown the evening before', fx: { before: 2, after: 7, icons: ['🍷', '✡️', '🌿'] } },
    { k: 'lunarny', name: 'Lunar New Year', icon: '🧧', date: (y) => fromCal(y, 'chinese', 'First Month', 1), fx: { before: 3, after: 2, icons: ['🧧', '🏮', '🎆', '🐉'] } },
    { k: 'eidfitr', name: 'Eid al-Fitr', icon: '🌙', date: (y) => fromCal(y, 'islamic-umalqura', 'Shawwal', 1), days: 3, note: 'may differ by a day where you live', fx: { before: 2, after: 2, icons: ['🌙', '⭐', '🏮'] } },
    { k: 'eidadha', name: 'Eid al-Adha', icon: '🕌', date: (y) => fromCal(y, 'islamic-umalqura', 'Dhuʻl-Hijjah', 10), days: 4, note: 'may differ by a day where you live' },
    { k: 'kwanzaa', name: 'Kwanzaa', icon: '🕯️', date: (y) => new Date(y, 11, 26), days: 7, fx: { before: 1, after: 6, icons: ['🕯️', '✨'], colors: ['#ff6b6b', '#5cc98a'] } }
  ];
  HOL.forEach((h) => { h.builtin = true; });
  let LIST = HOL;
  const MON = (m) => m - 1;
  /** a holiday you made: { k, name, icon, days, fx, rule: { type: fixed|nth|cal|dates, … } } */
  function ruleDate(r, y) {
    if (!r) return null;
    if (r.type === 'fixed') return new Date(y, MON(+r.m), +r.d);
    if (r.type === 'nth') return +r.n === -1 ? lastDow(y, +r.m, +r.dow) : nthDow(y, +r.m, +r.dow, +r.n);
    if (r.type === 'cal') return fromCal(y, r.cal, r.month, +r.day);
    if (r.type === 'easter') { const e = easter(y); e.setDate(e.getDate() + (+r.offset || 0)); return e; }
    return null; // 'dates' are handled by datesIn()
  }
  function configure({ custom = [], edits = {} } = {}) {
    const ed = (h) => { const e = edits[h.k]; return e ? { ...h, name: e.name || h.name, icon: e.icon || h.icon, days: e.days || h.days, fx: e.fx === false ? null : h.fx, edited: true } : h; };
    const mine = custom.filter((c) => c && c.k && c.name).map((c) => ({
      k: c.k, name: c.name, icon: c.icon || '🎉', days: Math.max(1, +c.days || 1), rule: c.rule, mine: true, note: c.note || '',
      date: (y) => ruleDate(c.rule, y),
      fx: c.fx ? { before: +c.fxBefore || 3, after: Math.max(0, (+c.days || 1) - 1), icons: [c.icon || '🎉', '✨'] } : null
    }));
    LIST = [...HOL.map(ed), ...mine];
  }
  /** every first day of a holiday in year y */
  function datesIn(h, y) {
    if (h.rule && h.rule.type === 'dates') return (h.rule.list || []).filter((d) => +String(d).slice(0, 4) === y).map((d) => new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)));
    const d = h.date(y); return d ? [d] : [];
  }
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  /** holiday days between two ISO dates (inclusive), skipping hidden keys. Multi-day holidays give one entry per day. */
  function between(from, to, hidden = []) {
    const out = [], y0 = +from.slice(0, 4) - 1, y1 = +to.slice(0, 4);
    for (let y = y0; y <= y1; y++) for (const h of LIST) {
      if (hidden.includes(h.k)) continue;
      for (const st of datesIn(h, y)) {
        const len = Math.max(1, +h.days || 1);
        for (let i = 0; i < len; i++) {
          const x = new Date(st.getFullYear(), st.getMonth(), st.getDate() + i), d = iso(x);
          if (d >= from && d <= to) out.push({ d, k: h.k, name: h.name, icon: h.icon, day: i + 1, len, start: iso(st), note: h.note || '' });
        }
      }
    }
    return out.sort((a, b) => a.d.localeCompare(b.d) || a.day - b.day);
  }
  /** next first day of a holiday on or after an ISO date */
  function nextOf(h, fromIso) { const y = +fromIso.slice(0, 4); for (const yy of [y, y + 1, y + 2]) for (const d of datesIn(h, yy)) { const x = iso(d); if (x >= fromIso) return x; } return ''; }

  /* ---------- seasons + which holiday is "on" today ---------- */
  function season(d = new Date()) {
    const md = (d.getMonth() + 1) * 100 + d.getDate();
    if (md >= 1201 || md <= 228) return { k: 'snow', name: 'Winter snow', icons: ['❄', '❅', '✻'], colors: ['#ffffff', '#e6f2ff', '#d8ecff'] };
    if (md >= 320 && md <= 531) return { k: 'petals', name: 'Spring petals', icons: ['❀', '✿'], colors: ['#ffd1dc', '#fff0f5', '#ffe4a8'] };
    if (md >= 621 && md <= 831) return { k: 'sun', name: 'Summer sparkles', icons: ['✦', '·', '✧'], colors: ['#ffe9a8', '#ffffff', '#ffd27a'] };
    if (md >= 923 && md <= 1130) return { k: 'leaves', name: 'Autumn leaves', icons: ['🍂', '🍁'], colors: [] };
    return null;
  }
  const dayNo = (d) => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 864e5);
  function holiday(d = new Date(), hidden = []) {
    const today = dayNo(d); let best = null;
    for (const h of LIST) {
      if (!h.fx || hidden.includes(h.k)) continue;
      for (const y of [d.getFullYear() - 1, d.getFullYear(), d.getFullYear() + 1]) for (const st of datesIn(h, y)) {
        const diff = dayNo(st) - today;
        if (diff > h.fx.before || -diff > h.fx.after) continue;
        const score = Math.abs(diff) * 2 + (diff < 0 ? 1 : 0);
        if (!best || score < best.score) best = { k: h.k, name: h.name, icons: h.fx.icons, colors: h.fx.colors || [], diff, score };
      }
    }
    return best;
  }

  /* ---------- the animation ---------- */
  const reduced = () => global.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf = 0, dayKey = '', vis = null, rsz = null, opts = null, barEl = null;
  function stop() {
    cancelAnimationFrame(raf); document.querySelectorAll('.season-fx').forEach((c) => c.remove());
    if (vis) document.removeEventListener('visibilitychange', vis);
    if (rsz) removeEventListener('resize', rsz);
    vis = rsz = null;
  }
  function start(bar, o = {}, at) {
    stop(); opts = o; barEl = bar;
    const d = at || new Date(); dayKey = d.toDateString();
    const sn = o.season !== false ? season(d) : null, hd = o.holiday !== false ? holiday(d, o.hidden || []) : null;
    if ((!sn && !hd) || reduced() || !bar) return { season: sn, holiday: hd };
    const sets = [sn, hd].filter(Boolean);
    const cv = document.createElement('canvas'); cv.className = 'season-fx'; cv.setAttribute('aria-hidden', 'true');
    cv.dataset.season = sn ? sn.k : ''; cv.dataset.holiday = hd ? hd.k : '';
    bar.prepend(cv);
    const ctx = cv.getContext('2d'), dpr = Math.min(2, global.devicePixelRatio || 1);
    const size = () => { cv.width = bar.clientWidth * dpr; cv.height = bar.clientHeight * dpr; };
    size(); rsz = size; addEventListener('resize', size);
    const n = Math.max(8, Math.min(22, Math.round(bar.clientWidth / 60)));
    const P = Array.from({ length: n }, (_, i) => {
      const set = sets.length > 1 ? (i % 2 ? hd : sn) : sets[0];
      return { set, x: Math.random(), y: Math.random(), s: (set === hd ? 0.85 : 0.6) + Math.random() * 0.8, v: 0.08 + Math.random() * 0.12, w: Math.random() * Math.PI * 2, i: Math.floor(Math.random() * set.icons.length), c: set.colors.length ? set.colors[Math.floor(Math.random() * set.colors.length)] : null, r: Math.random() * Math.PI };
    });
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(50, now - last) / 1000; last = now;
      if (!cv.isConnected) return;
      const Wc = cv.width, Hc = cv.height; ctx.clearRect(0, 0, Wc, Hc);
      P.forEach((p) => {
        const k = p.set.k, slow = k === 'sun' || k === 'july4' || k === 'newyear' || k === 'nye';
        p.y += p.v * dt * (slow ? 0.45 : 1); p.w += dt * 1.4; p.r += dt * 0.6;
        if (p.y > 1.15) { p.y = -0.15; p.x = Math.random(); }
        const x = (p.x + Math.sin(p.w) * 0.015) * Wc, y = p.y * Hc;
        ctx.save(); ctx.translate(x, y); ctx.rotate(k === 'leaves' || k === 'petals' ? Math.sin(p.r) * 0.8 : Math.sin(p.r) * 0.25);
        ctx.globalAlpha = slow ? 0.55 + Math.sin(p.w * 2) * 0.35 : 0.8;
        ctx.font = `${Math.round(14 * p.s * dpr)}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (p.c) ctx.fillStyle = p.c; ctx.fillText(p.set.icons[p.i], 0, 0); ctx.restore();
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    vis = () => { if (document.hidden) cancelAnimationFrame(raf); else if (cv.isConnected) { if (!at && new Date().toDateString() !== dayKey) { start(barEl, opts); return; } last = performance.now(); raf = requestAnimationFrame(tick); } };
    document.addEventListener('visibilitychange', vis);
    return { season: sn, holiday: hd };
  }
  // a new day can bring a new holiday
  setInterval(() => { if (barEl && opts && new Date().toDateString() !== dayKey) start(barEl, opts); }, 3600e3);

  global.Joy = { HOL, get list() { return LIST; }, configure, between, nextOf, datesIn, calMonths, fromCal, ruleDate, season, holiday, start, stop };
})(window);
