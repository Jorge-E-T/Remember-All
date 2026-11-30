/* Sounds for the glass ball — made on the device with Web Audio (no sound files).
   Sound.shake(): glass clinks + swishes while the ball shakes.
   Sound.whoosh(): a smoky whoosh when the "What does the ball remember?" window opens.
   Volume per device: localStorage ra.sound = off | quiet | normal (default normal). */
(function (global) {
  'use strict';
  let ctx = null, noise = null;
  const level = () => { try { return localStorage.getItem('ra.sound') || 'normal'; } catch (_) { return 'normal'; } };
  const vol = () => ({ off: 0, quiet: 0.35, normal: 1 }[level()] ?? 1);
  function ac() {
    const AC = global.AudioContext || global.webkitAudioContext; if (!AC) return null;
    if (!ctx) { try { ctx = new AC(); } catch (_) { return null; } }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!noise) { // one second of soft noise, reused for swishes and the whoosh
      const len = ctx.sampleRate, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
      let last = 0; for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.04 * w) / 1.04; d[i] = last * 3.2 + w * 0.15; }
      noise = b;
    }
    return ctx;
  }
  function out(c, g) { const m = c.createGain(); m.gain.value = g; m.connect(c.destination); return m; }
  // a small glass "clink": two bright partials that ring and fade
  function clink(c, dest, t, f, amp) {
    [[f, 1], [f * 2.76, 0.35], [f * 5.4, 0.12]].forEach(([fr, a]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(fr * (1 + (Math.random() - 0.5) * 0.01), t);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(amp * a, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35 + Math.random() * 0.15);
      o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.55);
    });
  }
  function swish(c, dest, t, dur, from, to, amp) {
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = noise; f.type = 'bandpass'; f.Q.value = 1.4;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(amp, t + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(dest); s.start(t, Math.random() * 0.3); s.stop(t + dur + 0.05);
  }
  function shake() {
    const v = vol(); if (!v) return; const c = ac(); if (!c) return;
    const t = c.currentTime + 0.01, dest = out(c, 0.55 * v);
    // three swings of the ball (matches the shake animation), each with a swish and a clink or two
    [0, 0.17, 0.36].forEach((dt, i) => {
      swish(c, dest, t + dt, 0.2, 500, 1800 - i * 300, 0.35);
      clink(c, dest, t + dt + 0.07, 2350 + Math.random() * 500, 0.22 - i * 0.04);
      if (i < 2) clink(c, dest, t + dt + 0.12, 3100 + Math.random() * 600, 0.1);
    });
    // a soft low rumble of smoke rolling inside
    const o = c.createOscillator(), g = c.createGain(); o.type = 'triangle';
    o.frequency.setValueAtTime(70, t); o.frequency.linearRampToValueAtTime(52, t + 0.6);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.7);
  }
  function whoosh() {
    const v = vol(); if (!v) return; const c = ac(); if (!c) return;
    const t = c.currentTime + 0.01, dest = out(c, 1.25 * v), dur = 0.95;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), f2 = c.createBiquadFilter(), g = c.createGain();
    s.buffer = noise; s.loop = true;
    f.type = 'bandpass'; f.Q.value = 0.9;
    f.frequency.setValueAtTime(260, t); f.frequency.exponentialRampToValueAtTime(2600, t + dur * 0.45); f.frequency.exponentialRampToValueAtTime(500, t + dur);
    f2.type = 'lowpass'; f2.frequency.value = 5200;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + dur * 0.4); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = g;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.setValueAtTime(-0.6, t); p.pan.linearRampToValueAtTime(0.6, t + dur); g.connect(p); node = p; }
    s.connect(f); f.connect(f2); f2.connect(g); node.connect(dest); s.start(t); s.stop(t + dur + 0.05);
    // a faint shimmer as the smoke clears
    clink(c, dest, t + dur * 0.55, 3900, 0.05);
  }
  global.Sound = { shake, whoosh, level };
})(window);
