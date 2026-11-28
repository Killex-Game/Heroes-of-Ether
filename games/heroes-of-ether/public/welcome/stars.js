"use strict";
(() => {
  const skyWidth = 1672;
  const skyHeight = 941;
  const starCount = 495;
  const steadyStarCount = 150;
  const turn = Math.PI * 2;

  function openSky(x, y) {
    // Both silhouettes are in the artwork's coordinates, before the viewport crops it.
    const horizon = 0.72 + 0.70 * (x - 0.10) ** 2;
    const moon = ((x - 0.92) / 0.037) ** 2 + ((y - 0.13) / 0.063) ** 2;
    return y < horizon && moon > 1;
  }

  function makeStars() {
    let seed = 49283;
    function random() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    const stars = [];
    function add(x, y, distant) {
      const strength = random();
      const beacon = !distant && strength > 0.92;
      stars.push({
        x, y, beacon,
        size: distant ? 3.6 + strength * 2.6 : beacon ? 15 : 5.2 + strength * 3.4,
        seconds: (distant ? 3.6 : 2.7) + random() * 3.8,
        warm: random() > 0.73,
        phase: random(),
        peak: distant ? 0.50 + strength * 0.30 : 0.64 + strength * 0.36,
      });
    }
    // Keep the original 99 foreground stars and their phases.
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 15; col++) {
        const x = (col + 0.08 + random() * 0.84) / 15;
        const y = (row + 0.08 + random() * 0.84) / 8;
        if (openSky(x, y)) add(x, y, false);
      }
    }
    while (stars.length < starCount) {
      const x = random(), y = random();
      if (!openSky(x, y)) continue;
      const nearStar = stars.some(s => (skyWidth * (s.x-x)) ** 2 + (skyHeight * (s.y-y)) ** 2 < 12 ** 2);
      if (!nearStar) add(x, y, true);
    }
    return stars;
  }

  function makeSprite(warm, beacon) {
    const tile = document.createElement("canvas");
    tile.width = tile.height = 48;
    const g = tile.getContext("2d");
    const rgb = warm ? "255,225,173" : "215,235,255";
    const halo = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    halo.addColorStop(0, "rgba(" + rgb + ",1)");
    halo.addColorStop(0.18, "rgba(" + rgb + ",0.96)");
    halo.addColorStop(0.34, "rgba(" + rgb + ",0.46)");
    halo.addColorStop(0.63, "rgba(" + rgb + ",0.10)");
    halo.addColorStop(1, "rgba(" + rgb + ",0)");
    g.fillStyle = halo;
    g.fillRect(0, 0, 48, 48);
    if (beacon) {
      g.fillStyle = "rgb(" + rgb + ")";
      g.beginPath();
      g.moveTo(24, 1); g.lineTo(27, 21); g.lineTo(47, 24); g.lineTo(27, 27);
      g.lineTo(24, 47); g.lineTo(21, 27); g.lineTo(1, 24); g.lineTo(21, 21);
      g.closePath();
      g.fill();
    }
    return tile;
  }

  window.drawWelcomeStars = (canvas) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return () => {};
    const stars = makeStars();
    // The last stars are the small, randomly distributed background points.
    const firstSteady = stars.length - steadyStarCount;
    const fixedLayer = document.createElement("canvas");
    fixedLayer.className = "welcome-stars welcome-fixed-stars";
    const fixedContext = fixedLayer.getContext("2d");
    canvas.before(fixedLayer);
    const sprites = [makeSprite(false, false), makeSprite(true, false), makeSprite(false, true), makeSprite(true, true)];
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let width, height, visible = [], timer = 0;

    function draw() {
      clearTimeout(timer);
      if (document.hidden) return;
      const time = performance.now() / 1000;
      const gentle = reduced.matches;
      ctx.clearRect(0, 0, width, height);
      for (const s of visible) {
        const angle = turn * (s.phase + time / (s.seconds + (gentle ? 4 : 0)));
        const trough = gentle ? 0.40 : 0.12;
        ctx.globalAlpha = trough + (s.peak - trough) * (0.5 - 0.5 * Math.cos(angle));
        ctx.drawImage(s.sprite, s.left, s.top, s.size, s.size);
      }
      timer = setTimeout(draw, gentle ? 100 : 1000 / 30);
    }

    function resize() {
      const bounds = canvas.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      if (!width || !height) return;
      const density = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      fixedLayer.width = canvas.width;
      fixedLayer.height = canvas.height;
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      fixedContext.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      const scale = Math.max(width / skyWidth, height / skyHeight);
      const paintedWidth = skyWidth * scale, paintedHeight = skyHeight * scale;
      visible = [];
      for (const [i, s] of stars.entries()) {
        const left = s.x * paintedWidth + (width - paintedWidth - s.size) / 2;
        const top = s.y * paintedHeight + (height - paintedHeight - s.size) / 2;
        if (left + s.size <= 0 || top + s.size <= 0 || left >= width || top >= height) continue;
        const sprite = sprites[Number(s.warm) + 2 * Number(s.beacon)];
        if (i >= firstSteady) {
          fixedContext.globalAlpha = s.peak * 0.74;
          fixedContext.drawImage(sprite, left, top, s.size, s.size);
        } else {
          visible.push({...s, left, top, sprite});
        }
      }
      draw();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    document.addEventListener("visibilitychange", resize);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", resize);
      fixedLayer.remove();
    };
  };
})();
