(() => {
  const canvas = document.getElementById("space");
  const ctx = canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DRIFT = 60;
  const CALM = 10;
  const BUSY = 30;

  let seed = 20261214;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const between = (a, b) => a + rand() * (b - a);

  let width, height, ratio, backdrop, twinklers, meteor = null, nextMeteor = 6;

  function paintBackdrop() {
    seed = 20261214;
    const w = width + DRIFT * 2, h = height + DRIFT * 2;
    backdrop = document.createElement("canvas");
    backdrop.width = w * ratio;
    backdrop.height = h * ratio;
    const g = backdrop.getContext("2d");
    g.scale(ratio, ratio);

    const sky = g.createRadialGradient(w * 0.55, h * 0.45, 0, w * 0.55, h * 0.45, Math.max(w, h) * 0.75);
    sky.addColorStop(0, "#070b12");
    sky.addColorStop(0.6, "#030508");
    sky.addColorStop(1, "#000");
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);

    glow(g, w * 0.82, h * 0.25, Math.max(w, h) * 0.32, "31, 138, 156", 0.07);
    glow(g, w * 0.15, h * 0.78, Math.max(w, h) * 0.3, "92, 64, 150", 0.06);
    glow(g, w * 0.62, h * 0.9, Math.max(w, h) * 0.22, "160, 80, 110", 0.035);

    milkyWay(g, w, h);

    for (let i = 0; i < (w * h) / 1100; i++) {
      const tint = rand();
      const color = tint < 0.12 ? "170, 200, 255" : tint > 0.93 ? "255, 214, 170" : "255, 255, 255";
      dot(g, rand() * w, rand() * h, between(0.25, 0.85), `rgba(${color}, ${between(0.15, 0.7)})`);
    }

    for (let i = 0; i < 22; i++) brightStar(g, rand() * w, rand() * h, between(0.9, 1.7));

    galaxy(g, w * 0.66, h * 0.14, 34, -0.5);
  }

  function glow(g, x, y, r, rgb, alpha) {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    grad.addColorStop(0.5, `rgba(${rgb}, ${alpha * 0.4})`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  function dot(g, x, y, r, color) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  function milkyWay(g, w, h) {
    const along = (t, spread) => {
      const x = t * w, y = h * 0.95 - t * h * 0.85;
      const off = (rand() + rand() + rand() - 1.5) * spread;
      return [x + off * 0.55, y + off];
    };
    for (let i = 0; i < 70; i++) {
      const [x, y] = along(rand(), h * 0.11);
      glow(g, x, y, between(60, 170), i % 5 ? "175, 190, 225" : "215, 190, 230", 0.045);
    }
    for (let i = 0; i < 26; i++) {
      const [x, y] = along(rand(), h * 0.05);
      const dust = g.createRadialGradient(x, y, 0, x, y, between(30, 90));
      dust.addColorStop(0, "rgba(0, 0, 0, 0.35)");
      dust.addColorStop(1, "rgba(0, 0, 0, 0)");
      g.fillStyle = dust;
      g.fillRect(x - 90, y - 90, 180, 180);
    }
    for (let i = 0; i < (w * h) / 300; i++) {
      const [x, y] = along(rand(), h * 0.09);
      dot(g, x, y, between(0.2, 0.6), `rgba(235, 240, 255, ${between(0.1, 0.5)})`);
    }
  }

  function brightStar(g, x, y, r) {
    glow(g, x, y, r * 7, "210, 225, 255", 0.22);
    dot(g, x, y, r, "rgba(255, 255, 255, 0.95)");
    g.strokeStyle = "rgba(220, 230, 255, 0.18)";
    g.lineWidth = 0.6;
    g.beginPath();
    g.moveTo(x - r * 9, y); g.lineTo(x + r * 9, y);
    g.moveTo(x, y - r * 9); g.lineTo(x, y + r * 9);
    g.stroke();
  }

  function galaxy(g, x, y, r, tilt) {
    g.save();
    g.translate(x, y);
    g.rotate(tilt);
    g.scale(1, 0.32);
    glow(g, 0, 0, r * 1.3, "200, 190, 255", 0.1);
    glow(g, 0, 0, r * 0.3, "255, 240, 220", 0.18);
    for (let i = 0; i < 160; i++) {
      const a = rand() * Math.PI * 4, d = (a / (Math.PI * 4)) * r;
      dot(g, Math.cos(a) * d * 1.3, Math.sin(a) * d * 1.3, 0.45, `rgba(220, 225, 255, ${between(0.06, 0.22)})`);
    }
    g.restore();
  }

  function makeTwinklers() {
    twinklers = Array.from({ length: Math.round((width * height) / 9000) }, () => ({
      x: rand() * (width + DRIFT * 2),
      y: rand() * (height + DRIFT * 2),
      r: between(0.5, 1.3),
      speed: between(0.3, 1.1),
      phase: rand() * Math.PI * 2,
      peak: between(0.55, 1),
    }));
  }

  function launchMeteor() {
    const angle = between(2.4, 2.8);
    meteor = { x: between(width * 0.45, width), y: between(0, height * 0.35),
               dx: Math.cos(angle) * 9, dy: Math.sin(angle) * 9, life: 0, length: between(80, 140) };
  }

  function drift() {
    if (typeof map === "undefined") return [0, 0];
    const c = map.getCenter();
    return [-DRIFT - Math.sin((c.lng * Math.PI) / 180) * DRIFT, -DRIFT + (c.lat / 90) * DRIFT * 0.5];
  }

  function slide() {
    const [x, y] = drift();
    canvas.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  function draw(time) {
    const t = time / 1000;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(backdrop, 0, 0);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    for (const s of twinklers) {
      const fade = 0.5 + 0.5 * Math.sin(t * s.speed + s.phase);
      const alpha = s.peak * fade * fade;
      if (alpha < 0.03) continue;
      const { x, y } = s;
      if (s.r > 1) {
        const halo = ctx.createRadialGradient(x, y, 0, x, y, s.r * 5);
        halo.addColorStop(0, `rgba(255, 255, 255, ${alpha * 0.35})`);
        halo.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = halo;
        ctx.fillRect(x - s.r * 5, y - s.r * 5, s.r * 10, s.r * 10);
      }
      dot(ctx, x, y, s.r, `rgba(255, 255, 255, ${alpha})`);
    }

    if (meteor) {
      meteor.life += 1;
      meteor.x += meteor.dx;
      meteor.y += meteor.dy;
      const fade = Math.sin(Math.min(meteor.life / 26, 1) * Math.PI);
      const tailX = meteor.x - meteor.dx / 9 * meteor.length, tailY = meteor.y - meteor.dy / 9 * meteor.length;
      const streak = ctx.createLinearGradient(meteor.x, meteor.y, tailX, tailY);
      streak.addColorStop(0, `rgba(255, 255, 255, ${0.85 * fade})`);
      streak.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.strokeStyle = streak;
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(meteor.x, meteor.y); ctx.lineTo(tailX, tailY); ctx.stroke();
      if (meteor.life > 26) meteor = null;
    } else if (t > nextMeteor && !still) {
      launchMeteor();
      nextMeteor = t + between(8, 18);
    }
  }

  let running = false, last = 0;
  function frame(time) {
    if (!running) return;
    if (time - last >= 1000 / (meteor ? BUSY : CALM)) { last = time; draw(time); }
    requestAnimationFrame(frame);
  }

  const shade = document.getElementById("globe-shade");
  function placeShade() {
    if (!shade || typeof map === "undefined") return;
    const zoom = map.getZoom(), pitch = map.getPitch();
    const full = (512 * 2 ** zoom) / (2 * Math.PI) / Math.cos((map.getCenter().lat * Math.PI) / 180);
    const away = map.transform.cameraToCenterDistance;
    const r = (away * full) / Math.sqrt((away + full) ** 2 - full ** 2);
    const middle = map.transform.centerPoint;

    const show = Math.max(0, Math.min(1, (3 - zoom) / 0.6)) * Math.max(0, 1 - pitch / 8);
    shade.style.opacity = show;
    if (!show) return;

    shade.style.transform = `translate(${middle.x - r}px, ${middle.y - r}px) scale(${r / 270})`;
  }

  function update() {
    placeShade();
    const zoom = typeof map === "undefined" ? 0 : map.getZoom();
    const visible = Math.max(0, Math.min(1, (7 - zoom) / 2));
    canvas.style.opacity = visible;
    const shouldRun = visible > 0 && !document.hidden && !still;
    if (shouldRun && !running) { running = true; requestAnimationFrame(frame); }
    if (!shouldRun) { running = false; if (visible > 0) draw(performance.now()); }
  }

  function resize() {
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = innerWidth;
    height = innerHeight;
    canvas.width = (width + DRIFT * 2) * ratio;
    canvas.height = (height + DRIFT * 2) * ratio;
    canvas.style.width = `${width + DRIFT * 2}px`;
    canvas.style.height = `${height + DRIFT * 2}px`;
    slide();
    paintBackdrop();
    makeTwinklers();
    draw(performance.now());
  }

  resize();
  update();
  addEventListener("resize", resize);
  document.addEventListener("visibilitychange", update);
  if (typeof map !== "undefined") {
    map.on("zoom", update);
    map.on("move", () => { placeShade(); if (canvas.style.opacity !== "0") slide(); });
    map.on("resize", placeShade);

    const gliding = () => document.body.classList.toggle("is-gliding", map.isMoving() && map.getZoom() < 3.2);
    map.on("move", gliding);
    map.on("moveend", gliding);
  }
})();
