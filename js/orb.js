/* The glass ball: clear glass with thick red smoke swirling inside (canvas animation).
   Orb.mount(hostElement, sizeInPixels, mood)  — mood: 'calm' | 'busy' | 'hot' */
(function (global) {
  'use strict';
  const reduceMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rnd = (a, b) => a + Math.random() * (b - a);
  let sprites = null;
  function makeSprites() {
    // soft, lumpy smoke puffs in a few shades of red
    const shades = ['48,0,6', '120,6,12', '175,14,20', '215,30,28', '250,72,52'];
    return shades.map((rgb) => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d');
      for (let i = 0; i < 20; i++) {
        const x = 64 + rnd(-24, 24), y = 64 + rnd(-24, 24), r = rnd(16, 38);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `rgba(${rgb},${rnd(0.16, 0.32).toFixed(2)})`);
        gr.addColorStop(0.55, `rgba(${rgb},${rnd(0.06, 0.12).toFixed(2)})`);
        gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
      return c;
    });
  }
  const orbs = new Set();
  let raf = 0, t0 = 0;
  function Orb(canvas, { puffs = 56 } = {}) {
    sprites = sprites || makeSprites();
    const P = [];
    for (let i = 0; i < puffs; i++) {
      const inner = Math.random();
      P.push({
        a0: rnd(0, Math.PI * 2), r: 0.08 + inner * 0.56, y: rnd(-0.42, 0.42),
        w: (0.55 - inner * 0.3) * (Math.random() < 0.12 ? -0.6 : 1), // inner smoke swirls faster; a few eddies go the other way
        f: rnd(0.3, 0.9), ph: rnd(0, 6.28), s: rnd(0.38, 0.82), al: rnd(0.42, 0.78),
        rot: rnd(0, 6.28), rs: rnd(-0.5, 0.5), sp: Math.min(4, Math.floor(Math.random() * 5.2))
      });
    }
    const o = { canvas, P, mood: 'calm', draw };
    function size() {
      const css = canvas.clientWidth || +canvas.dataset.size || 120, dpr = Math.min(2, window.devicePixelRatio || 1);
      const px = Math.round(css * dpr);
      if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
      return px;
    }
    let off = null;
    function draw(t) {
      const W = size(), g = canvas.getContext('2d');
      const R = W * 0.4, cx = W / 2, cy = W * 0.45;
      const hot = o.mood === 'hot', speed = hot ? 1.7 : o.mood === 'busy' ? 1.15 : 0.8;
      const tt = t * speed;
      g.clearRect(0, 0, W, W);
      // soft red-tinted shadow on the "table"
      let gr = g.createRadialGradient(cx, W * 0.93, 0, cx, W * 0.93, R * 0.95);
      gr.addColorStop(0, 'rgba(120,10,10,.28)'); gr.addColorStop(0.5, 'rgba(60,0,0,.1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.save(); g.translate(0, W * 0.93); g.scale(1, 0.22); g.translate(0, -W * 0.93); g.fillStyle = gr; g.beginPath(); g.arc(cx, W * 0.93, R * 0.95, 0, 7); g.fill(); g.restore();

      // 1) the clear glass: a faint tint, darker where the edge bends the light
      g.save(); g.beginPath(); g.arc(cx, cy, R, 0, 7); g.clip();
      gr = g.createRadialGradient(cx - R * 0.2, cy - R * 0.25, R * 0.1, cx, cy, R);
      gr.addColorStop(0, 'rgba(255,250,248,.10)'); gr.addColorStop(0.72, 'rgba(60,40,45,.10)'); gr.addColorStop(0.93, 'rgba(30,10,15,.30)'); gr.addColorStop(1, 'rgba(255,255,255,.18)');
      g.fillStyle = gr; g.fillRect(cx - R, cy - R, 2 * R, 2 * R);

      // 2) the smoke, drawn on its own layer so it can fade before the glass edge
      if (!off || off.width !== W) { off = document.createElement('canvas'); off.width = off.height = W; }
      const s2 = off.getContext('2d');
      s2.globalCompositeOperation = 'source-over'; s2.globalAlpha = 1; s2.clearRect(0, 0, W, W);
      gr = s2.createRadialGradient(cx, cy + R * 0.08, 0, cx, cy, R * 0.9);
      gr.addColorStop(0, 'rgba(150,10,16,.80)'); gr.addColorStop(0.65, 'rgba(105,4,10,.62)'); gr.addColorStop(1, 'rgba(60,0,6,.25)');
      s2.fillStyle = gr; s2.fillRect(0, 0, W, W);
      const L = o.P.map((p) => {
        const a = p.a0 + tt * p.w, r = p.r * R * (0.86 + 0.14 * Math.sin(tt * p.f + p.ph));
        const z = Math.sin(a) * r;
        return { p, x: cx + Math.cos(a) * r, y: cy + p.y * R + Math.sin(tt * 0.33 + p.ph) * 0.16 * R + Math.cos(a * 2 + p.ph) * 0.07 * R, z };
      }).sort((u, v) => u.z - v.z);
      for (const q of L) {
        const p = q.p, k = 1 + (q.z / R) * 0.22, sz = p.s * R * k * 1.05, front = (q.z / R + 1) / 2;
        s2.globalAlpha = p.al * (0.5 + 0.5 * front);
        s2.save(); s2.translate(q.x, q.y); s2.rotate(p.rot + tt * p.rs);
        s2.drawImage(sprites[front < 0.3 ? 0 : Math.min(4, p.sp + (front > 0.8 ? 1 : 0))], -sz, -sz, 2 * sz, 2 * sz);
        s2.restore();
      }
      // swirling ribbons of bright smoke
      s2.globalCompositeOperation = 'lighter'; s2.lineCap = 'round';
      for (let i = 0; i < 5; i++) {
        const base = tt * (0.42 + i * 0.07) * (i % 2 ? -1 : 1) + i * 1.3, tilt = 0.45 + 0.25 * Math.sin(tt * 0.2 + i);
        const yOff = Math.sin(tt * 0.25 + i * 2) * 0.22 * R;
        s2.beginPath();
        for (let u = 0; u <= 1.0001; u += 0.04) {
          const th = base + u * 3.6, rr = R * (0.12 + 0.62 * u) * (0.9 + 0.1 * Math.sin(tt + i + u * 5));
          const x = cx + Math.cos(th) * rr, y = cy + yOff + Math.sin(th) * rr * tilt + (u - 0.5) * 0.2 * R * Math.sin(i);
          if (u === 0) s2.moveTo(x, y); else s2.lineTo(x, y);
        }
        [[0.22, 0.04], [0.13, 0.06], [0.07, 0.08], [0.03, 0.09]].forEach(([w, al]) => {
          s2.lineWidth = R * w; s2.strokeStyle = `rgba(255,${80 + i * 12},${55 + i * 6},${(al * (hot ? 1.25 : 1)).toFixed(3)})`; s2.stroke();
        });
      }
      // a heart of light deep in the smoke — pulses harder when something is overdue
      const pulse = hot ? 0.24 + 0.14 * Math.sin(t * 3.2) : 0.13 + 0.05 * Math.sin(t * 1.2);
      gr = s2.createRadialGradient(cx, cy + R * 0.05, 0, cx, cy, R * 0.65);
      gr.addColorStop(0, `rgba(255,75,50,${pulse.toFixed(3)})`); gr.addColorStop(1, 'rgba(255,40,20,0)');
      s2.fillStyle = gr; s2.fillRect(0, 0, W, W);
      // fade the smoke out before it touches the glass, so the ball stays clear at the rim
      s2.globalCompositeOperation = 'destination-in'; s2.globalAlpha = 1;
      gr = s2.createRadialGradient(cx, cy, R * 0.55, cx, cy, R * 0.97);
      gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(0.7, 'rgba(0,0,0,.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      s2.fillStyle = gr; s2.fillRect(0, 0, W, W);
      g.drawImage(off, 0, 0);

      // 3) glass effects on top
      g.globalCompositeOperation = 'lighter';
      gr = g.createRadialGradient(cx + R * 0.3, cy + R * 0.66, 0, cx + R * 0.3, cy + R * 0.66, R * 0.5);
      gr.addColorStop(0, 'rgba(255,140,110,.30)'); gr.addColorStop(1, 'rgba(255,90,60,0)');
      g.fillStyle = gr; g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
      g.globalCompositeOperation = 'source-over';
      // window reflection (big soft) + a sharp sparkle
      g.save(); g.translate(cx - R * 0.38, cy - R * 0.48); g.rotate(-0.62); g.scale(1, 0.5);
      gr = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.4);
      gr.addColorStop(0, 'rgba(255,255,255,.55)'); gr.addColorStop(0.5, 'rgba(255,255,255,.18)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 0, R * 0.4, 0, 7); g.fill(); g.restore();
      g.save(); g.translate(cx - R * 0.44, cy - R * 0.54); g.rotate(-0.62); g.scale(1, 0.5);
      g.fillStyle = 'rgba(255,255,255,.92)'; g.beginPath(); g.arc(0, 0, R * 0.07, 0, 7); g.fill(); g.restore();
      // curved reflections along the edge
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = R * 0.035; g.beginPath(); g.arc(cx, cy, R * 0.9, -0.3, 0.5); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = R * 0.025; g.beginPath(); g.arc(cx, cy, R * 0.9, 2.2, 2.9); g.stroke();
      g.restore();
      // glass rim
      gr = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      gr.addColorStop(0, 'rgba(255,255,255,.85)'); gr.addColorStop(0.5, 'rgba(160,150,150,.35)'); gr.addColorStop(1, 'rgba(255,180,160,.6)');
      g.strokeStyle = gr; g.lineWidth = Math.max(1, W * 0.007); g.beginPath(); g.arc(cx, cy, R - g.lineWidth / 2, 0, 7); g.stroke();
      gr = g.createLinearGradient(cx, cy - R, cx, cy + R);
      gr.addColorStop(0, 'rgba(40,20,20,.25)'); gr.addColorStop(1, 'rgba(40,20,20,.1)');
      g.strokeStyle = gr; g.lineWidth = Math.max(1, W * 0.004); g.beginPath(); g.arc(cx, cy, R * 0.985, 0, 7); g.stroke();
    }
    orbs.add(o);
    if (reduceMotion()) draw(9); else loop();
    return o;
  }
  function loop() {
    if (raf) return;
    t0 = t0 || performance.now();
    const step = (now) => {
      raf = 0;
      if (document.hidden) { raf = requestAnimationFrame(step); return; }
      const t = (now - t0) / 1000;
      for (const o of [...orbs]) {
        if (!o.canvas.isConnected) { orbs.delete(o); continue; }
        if (!o.canvas.offsetParent) continue; // on a hidden tab — skip, saves battery
        o.draw(t);
      }
      if (orbs.size) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  // keep one ball per canvas; re-use it when a card re-renders
  function orbIn(host, sizePx, mood) {
    let c = host.querySelector('canvas.rmb-orb');
    if (!c) { c = document.createElement('canvas'); c.className = 'rmb-orb'; c.style.width = c.style.height = sizePx + 'px'; c.dataset.size = sizePx; c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Glass ball with red smoke'); host.appendChild(c); }
    let o = [...orbs].find((x) => x.canvas === c);
    if (!o) o = Orb(c, { puffs: sizePx > 160 ? 64 : 44 });
    o.mood = mood;
    if (reduceMotion()) o.draw(9); else loop();
    return o;
  }
  global.Orb = { mount: orbIn };
})(window);
