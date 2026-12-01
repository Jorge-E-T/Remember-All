/* =========================================================
   Voice input for Remember-All
   • 🎤 buttons on text fields (speech → text, Web Speech API).
   • "Say it" understands a whole sentence and fills a form:
       "pay the water bill next Friday at 3 pm, personal"
       "vacation from December 20 to December 27"
       "paid 450 dollars by check 1043 to Storage King for rent"
       "received 60 in cash from the neighbor yesterday"
   ========================================================= */
(function (global) {
  'use strict';
  const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
  const lang = () => { try { return localStorage.getItem('ra.voiceLang') || 'en-US'; } catch (_) { return 'en-US'; } };
  let cur = null;

  const ERR = {
    'not-allowed': 'The microphone is blocked. Allow it for this site (the 🔒 or ⓘ next to the address).',
    'service-not-allowed': 'Speech typing isn’t allowed in this browser. Try Chrome, or the 🎤 on your phone’s keyboard.',
    'no-speech': 'I didn’t hear anything — try again a bit closer to the mic.',
    'audio-capture': 'No microphone was found.',
    network: 'Speech typing needs an internet connection.'
  };
  function stop() { if (cur) { try { cur.stop(); } catch (_) { /* ignore */ } } }
  /** listen once. onText(text, isFinal) as words arrive; onEnd(finalText, errorMessage) */
  function listen({ onText, onEnd } = {}) {
    if (!SR) { onEnd && onEnd('', 'Speech typing isn’t available in this browser. Use the 🎤 on your phone’s keyboard instead.'); return null; }
    stop();
    const r = new SR(); r.lang = lang(); r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    let text = '', err = '';
    r.onresult = (e) => { text = [...e.results].map((x) => x[0].transcript).join(' ').replace(/\s+/g, ' ').trim(); onText && onText(text, e.results[e.results.length - 1].isFinal); };
    r.onerror = (e) => { err = ERR[e.error] || (e.error === 'aborted' ? '' : 'Speech typing stopped: ' + e.error); };
    r.onend = () => { if (cur === r) cur = null; onEnd && onEnd(text, err); };
    try { r.start(); cur = r; } catch (e) { onEnd && onEnd('', e.message); return null; }
    return r;
  }

  /* ---------- 🎤 buttons on fields ---------- */
  function attach(root) {
    if (!SR || !root) return;
    root.querySelectorAll('input[data-mic], textarea[data-mic]').forEach((inp) => {
      if (inp.closest('.mic-wrap')) return;
      const wrap = document.createElement('span'); wrap.className = 'mic-wrap' + (inp.tagName === 'TEXTAREA' ? ' ta' : '');
      inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'mic'; b.title = 'Speak instead of typing'; b.setAttribute('aria-label', 'Speak instead of typing'); b.textContent = '🎤';
      wrap.appendChild(b);
      b.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (b.classList.contains('on')) { stop(); return; }
        const base = inp.value.trim();
        b.classList.add('on');
        listen({
          onText: (t) => { inp.value = (base ? base + ' ' : '') + t; inp.dispatchEvent(new Event('input', { bubbles: true })); },
          onEnd: (t, err) => { b.classList.remove('on'); if (err && global.RA) RA.toast(err, 'err'); if (t && inp.tagName === 'INPUT' && !base) inp.value = cap(inp.value); inp.focus(); }
        });
      });
    });
  }

  /* ---------- understanding a sentence ---------- */
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const M = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const W = '(?:sun|mon|tue(?:s)?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)day';
  const ORD = '(?:st|nd|rd|th)?';
  const DATE = `(?:the day after tomorrow|day after tomorrow|today|tonight|tomorrow|yesterday|next week|next month|in (?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) (?:days?|weeks?)|(?:next |this |last |coming )?${W}|${M}\\.? \\d{1,2}${ORD}(?:,? \\d{4})?|(?:the )?\\d{1,2}${ORD} (?:of )?${M}(?:,? \\d{4})?|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)`;

  function dateOf(phrase, base, past) {
    const p = phrase.toLowerCase().replace(/[.,]/g, '').replace(/^the /, '').trim();
    const d = new Date(base + 'T12:00:00');
    const add = (n) => { d.setDate(d.getDate() + n); return iso(d); };
    if (p === 'today' || p === 'tonight') return iso(d);
    if (p === 'tomorrow') return add(1);
    if (p === 'yesterday') return add(-1);
    if (/day after tomorrow/.test(p)) return add(2);
    if (p === 'next week') return add(7);
    if (p === 'next month') { d.setMonth(d.getMonth() + 1); return iso(d); }
    let m = p.match(/^in (\w+) (day|week)s?$/);
    if (m) { const n = /^\d+$/.test(m[1]) ? +m[1] : NUMW[m[1]] || 1; return add(m[2] === 'week' ? n * 7 : n); }
    m = p.match(new RegExp(`^(next |this |last |coming )?(${W})$`));
    if (m) {
      const want = DOWS.indexOf(m[2].slice(0, 3)), now = d.getDay();
      if (m[1] === 'last ' || (past && !m[1])) { let back = (now - want + 7) % 7 || 7; return add(-back); }
      let fwd = (want - now + 7) % 7; if (m[1] === 'next ' && fwd === 0) fwd = 7; else if (m[1] === 'next ' && fwd < 7) fwd += 0; if (fwd === 0 && !m[1]) fwd = 0;
      return add(fwd);
    }
    const mk = (mon, day, yr) => {
      const y = yr ? (+yr < 100 ? 2000 + +yr : +yr) : d.getFullYear();
      const x = new Date(y, mon, +day, 12);
      if (!yr) { const diff = (x - d) / 86400000; if (!past && diff < -45) x.setFullYear(y + 1); if (past && diff > 45) x.setFullYear(y - 1); }
      return iso(x);
    };
    m = p.match(new RegExp(`^(${M}) (\\d{1,2})${ORD}(?: (\\d{4}))?$`));
    if (m) return mk(MONTHS[m[1].slice(0, 3)], m[2], m[3]);
    m = p.match(new RegExp(`^(\\d{1,2})${ORD} (?:of )?(${M})(?: (\\d{4}))?$`));
    if (m) return mk(MONTHS[m[2].slice(0, 3)], m[1], m[3]);
    m = p.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (m) return mk(+m[1] - 1, m[2], m[3]);
    return '';
  }
  function takeScope(s) {
    let scope = '';
    s = s.replace(/[,.]?\s*\b(?:for |it's |its )?(?:my )?(business|work|the shop|shop|personal|home|private)\b(?: stuff| thing| one| reminder| expense| payment)?/i, (all, w) => { scope = /business|work|shop/i.test(w) ? 'business' : 'personal'; return ' '; });
    return [s, scope];
  }
  function takeTime(s) {
    let time = '';
    const to24 = (h, mi, ap) => { h = +h; mi = +(mi || 0); if (ap) { const pm = /p/i.test(ap); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; } else if (h >= 1 && h <= 7) h += 12; return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : ''; };
    s = s.replace(/\b(?:at )?noon\b/i, () => { time = '12:00'; return ' '; });
    if (!time) s = s.replace(/\b(?:at |@ ?)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?=\s|$|[,.!?])/i, (a, h, mi, ap) => { time = to24(h, mi, ap); return ' '; });
    if (!time) s = s.replace(/\bat (\d{1,2})(?::(\d{2}))?\b(?!\s*(?:dollars|bucks|%))/i, (a, h, mi) => { time = to24(h, mi, ''); return time ? ' ' : a; });
    if (!time) s = s.replace(/\b(?:in the |this )?(morning|afternoon|evening)\b/i, (a, w) => { time = w === 'morning' ? '09:00' : w === 'afternoon' ? '14:00' : '18:00'; return ' '; });
    return [s, time];
  }
  function takeDates(s, base, past) {
    let due = '', end = '';
    s = s.replace(new RegExp(`\\b(?:from |starting |between )?(${DATE})\\s+(?:to|until|till|through|thru|and|-)\\s+(?:the )?(${DATE})\\b`, 'i'), (a, d1, d2) => { due = dateOf(d1, base, past); end = dateOf(d2, base, past); return ' '; });
    if (!due) s = s.replace(new RegExp(`\\b(?:on |by |due |before |for )?(${DATE})\\b`, 'i'), (a, d1) => { const x = dateOf(d1, base, past); if (!x) return a; due = x; return ' '; });
    if (!due) s = s.replace(/\b(?:this|the) weekend\b/i, () => { const d = new Date(base + 'T12:00:00'); const sat = (6 - d.getDay() + 7) % 7; d.setDate(d.getDate() + sat); due = iso(d); d.setDate(d.getDate() + 1); end = iso(d); return ' '; });
    if (end && due && end < due) end = '';
    return [s, due, end];
  }
  const tidy = (s) => s.replace(/\s+([,.!?])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').replace(/\s+\b(on|at|by|for|from|to|and|the|in|of|due)$/i, '').trim();

  function parseTodo(text, base) {
    let s = ' ' + String(text || '') + ' ', repeat = 'none';
    s = s.replace(/\b(?:every ?day|daily|each day)\b/i, () => { repeat = 'daily'; return ' '; })
      .replace(/\b(?:every week|weekly|each week)\b/i, () => { repeat = 'weekly'; return ' '; })
      .replace(/\b(?:every month|monthly|each month)\b/i, () => { repeat = 'monthly'; return ' '; })
      .replace(/\b(?:every year|yearly|annually|each year)\b/i, () => { repeat = 'yearly'; return ' '; });
    let due = '';
    if (repeat === 'none') s = s.replace(new RegExp(`\\bevery (${W})\\b`, 'i'), (a, w) => { repeat = 'weekly'; due = dateOf(w, base, false); return ' '; });
    let scope, time, end; [s, scope] = takeScope(s); [s, time] = takeTime(s);
    let d2; [s, d2, end] = takeDates(s, base, false); due = due || d2;
    if (time && !due) due = base;
    s = s.replace(/^\s*(?:please\s+|hey\s+)?(?:remind me (?:to|that|about)|remember (?:to|that)|i (?:need|have|got|must) to|don't forget (?:to|about)|do not forget (?:to|about)|to ?do:?|add (?:a )?reminder (?:to)?|reminder:?)\s+/i, '');
    const title = cap(tidy(s));
    return { title, due, end, time, scope, repeat };
  }
  function parsePay(text, base) {
    let s = ' ' + String(text || '') + ' ', dir = 'out', method = '', checkNo = '', amount = '';
    if (/\b(received|receive|got|collected|deposit(?:ed)?|paid me|gave me|sold)\b/i.test(s) || (/\bfrom\b/i.test(s) && !/\bto\b/i.test(s))) dir = 'in';
    let cardLast4 = '', cardBank = '';
    let invoices = [];
    s = s.replace(/\binv(?:oice)?s?\.?\s*(?:numbers?|nos?\.?|#)?\s*#?\s*([a-z]*-?\d[\w-]*(?:\s*(?:,|and|&|\+)\s*#?\s*[a-z]*-?\d[\w-]*)*)/i, (a, list) => { invoices = list.split(/\s*(?:,|and|&|\+)\s*/i).map((x) => x.replace(/^#\s*/, '').trim()).filter(Boolean); return ' '; });
    s = s.replace(/\b(?:on|with|using) (?:my |the )?([a-z][a-z&]*(?: [a-z&]+)?) (?:credit )?card\b/i, (a, b) => { if (/^(a|my|the|credit|debit)$/i.test(b)) return a; cardBank = b.replace(/\b\w/g, (c) => c.toUpperCase()); method = 'card'; return ' '; });
    s = s.replace(/\b(?:(?:credit )?card\s+)?(?:ending|ends)(?:\s+in|\s+with)?\s+(\d)\s*(\d)\s*(\d)\s*(\d)\b/i, (a, ...d) => { cardLast4 = d.slice(0, 4).join(''); method = 'card'; return ' card '; });
    s = s.replace(/\b(?:i )?wrote (?:a |out a )?(?:check|cheque)\b/i, () => { method = 'check'; return ' '; });
    s = s.replace(/\b(?:i )?(?:have )?(?:received|receive|got|collected|deposited|deposit|paid me|gave me|i paid|paid|spent|gave)\b/gi, ' ');
    s = s.replace(/\b(?:check|cheque)\s*(?:number|no\.?|num|#)\s*(\d+)/i, (a, n) => { checkNo = n; method = 'check'; return ' check '; });
    if (!checkNo) s = s.replace(/#\s?(\d{2,})/, (a, n) => { checkNo = n; method = 'check'; return ' '; });
    // amount: "$450.50", "450 dollars (and 50 cents)", otherwise the first plain number
    s = s.replace(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/, (a, n) => { amount = n.replace(/,/g, ''); return ' '; });
    if (!amount) s = s.replace(/\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:dollars?|bucks|usd)(?:\s+and\s+(\d{1,2})\s+cents?)?/i, (a, n, c) => { amount = n.replace(/,/g, '') + (c ? '.' + pad(c) : ''); return ' '; });
    if (!checkNo) s = s.replace(/\b(?:check|cheque)\s+(\d{3,6})\b/i, (a, n) => { if (!amount) return a; checkNo = n; method = 'check'; return ' check '; });
    let scope, due; [s, scope] = takeScope(s);
    [s, due] = takeDates(s, base, true);
    if (!amount) s = s.replace(/\b(\d[\d,]*(?:\.\d{1,2})?)\b/, (a, n) => { amount = n.replace(/,/g, ''); return ' '; });
    s = s.replace(/\b(?:by|with|in|using|via|as a|as|a)?\s*\b(check|cheque|cash|credit card|debit card|card|zelle|venmo|paypal|cash ?app|apple pay|google pay)\b/gi, (a, w) => { const l = w.toLowerCase(); if (!method) method = /check|cheque/.test(l) ? 'check' : l === 'cash' ? 'cash' : /^(credit card|card)$/.test(l) ? 'card' : 'other'; return ' '; });
    let memo = '';
    s = s.replace(/\bfor\s+(?=(?:to|from)\b)/gi, ' ').replace(/\bfor\s*$/i, ' ');
    s = s.replace(/\bfor\s+((?:(?!\bfor\b).)+)$/i, (a, m) => { memo = tidy(m); return ' '; });
    let party = '';
    s = s.replace(/\b(?:to|from)\s+(?:the\s+)?(.+)$/i, (a, p) => { party = tidy(p); return ' '; });
    if (!party) party = tidy(s.replace(/\b(?:a|an|the|payment|money|i|me)\b/gi, ' '));
    return { dir, method, amount, checkNo, cardLast4, cardBank, invoices, party: party ? cap(party) : '', memo: memo ? cap(memo) : '', date: due, scope };
  }

  global.Voice = { supported: !!SR, listen, stop, attach, parseTodo, parsePay, dateOf };
})(window);
