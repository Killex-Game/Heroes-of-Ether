"use strict";
(() => {
  const directory = "assets/events/winter-bustle/",
    colors = ["#ffc472", "#f56854", "#ffe393", "#badf87"];
  const sizes = { short: 276, medium: 396, long: 516 };
  // Each entry follows one edge of the approved frame. Different edges keep the longer sprigs apart.
  const frames = [
    ['body[data-winter="true"] #lobby:not([hidden])', ["top", "baubles", "long", 0.73]],
    [".profile-card", ["top", "bottom", "short", 0.29], ["bottom", "gift", "medium", 0.53]],
    [".promo-products", ["left", "left", "short", 0.5]],
    [".promo-events", ["bottom", "baubles", "long", 0.5]],
    [".promo-offers"],
    [".player-progress", ["top", "top", "medium", 0.31], ["bottom", "cane", "medium", 0.71]],
    ["#boosterExchangeButton", ["bottom", "berries", "medium", 0.5]],
    ["#clanDialog[open]", ["top", "gift", "medium", 0.7], ["left", "left", "medium", 0.34]],
    [
      "#etherGeneratorDialog[open]",
      ["top", "top", "medium", 0.66],
      ["right", "right", "medium", 0.48],
    ],
    [
      "#boosterDialog[open]",
      ["top", "gift", "medium", 0.25],
      ["left", "left", "medium", 0.7],
      ["bottom", "bottom", "short", 0.8],
    ],
    [
      "#rouletteDialog[open]",
      ["top", "baubles", "medium", 0.24],
      ["right", "right", "medium", 0.33],
      ["bottom", "bottom", "medium", 0.25],
    ],
    ["#questsDialog[open]", ["top", "berries", "short", 0.21], ["bottom", "bottom", "short", 0.82]],
    [
      "#boosterExchangeDialog[open]",
      ["top", "top", "short", 0.47],
      ["left", "left", "short", 0.46],
    ],
    [
      "#settingsMenu:not([hidden])",
      ["top", "cane", "short", 0.51],
      ["bottom", "bottom", "short", 0.72],
    ],
    [
      "#playerFeedbackDialog[open]",
      ["top", "top", "short", 0.55],
      ["right", "right", "short", 0.62],
    ],
  ];
  const images = new Map(),
    canvases = new Map();
  let active = false,
    scheduled = 0;
  let artRevision = 0;
  const schedule = () => {
    if (active && !scheduled) scheduled = requestAnimationFrame(sync);
  };
  function art(name) {
    if (!images.has(name)) {
      const im = new Image();
      im.onload = () => {
        if (images.get(name) !== im) return;
        artRevision++;
        schedule();
      };
      im.src = directory + name + ".webp";
      images.set(name, im);
    }
    const im = images.get(name);
    return im.naturalWidth ? im : null;
  }
  function edgePoint(distance, w, h, r) {
    const lengths = [
      w - 2 * r,
      (Math.PI * r) / 2,
      h - 2 * r,
      (Math.PI * r) / 2,
      w - 2 * r,
      (Math.PI * r) / 2,
      h - 2 * r,
      (Math.PI * r) / 2,
    ];
    let k = 0;
    while (k < 7 && distance > lengths[k]) distance -= lengths[k++];
    if (k === 0) return [r + distance, 0, 0];
    if (k === 2) return [w, r + distance, Math.PI / 2];
    if (k === 4) return [w - r - distance, h, Math.PI];
    if (k === 6) return [0, h - r - distance, -Math.PI / 2];
    const corner = (k - 1) / 2,
      angle = ((corner - 1) * Math.PI) / 2 + distance / r;
    const cx = corner < 2 ? w - r : r,
      cy = corner === 0 || corner === 3 ? r : h - r;
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r, angle + Math.PI / 2];
  }
  function draw(host, canvas, sprigs) {
    const w = host.clientWidth,
      h = host.clientHeight;
    if (!w || !h) return;
    const density = Math.min(2, devicePixelRatio || 1),
      scale = Math.min(1, Math.max(0.46, innerWidth / 1680));
    canvas.width = Math.round(w * density);
    canvas.height = Math.round(h * density);
    const ctx = canvas.getContext("2d");
    ctx.scale(density, density);
    const inset = host.id === "lobby" ? 8 : 2,
      r = Math.min(
        Math.max(5, parseFloat(getComputedStyle(host).borderTopLeftRadius) || 12),
        w / 3,
        h / 3,
      );
    ctx.translate(inset, inset);
    const width = w - 2 * inset,
      height = h - 2 * inset;
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, r);
    ctx.lineWidth = 2.2 * scale;
    ctx.strokeStyle = "#294a36";
    ctx.stroke();
    ctx.lineWidth = 0.7 * scale;
    ctx.strokeStyle = "#a5ae80";
    ctx.stroke();
    const perimeter = 2 * (width + height) - 8 * r + 2 * Math.PI * r,
      count = Math.max(4, Math.round(perimeter / (65 * scale)));
    for (let i = 0; i < count; i++) {
      const [x, y, a] = edgePoint((perimeter * (i + 0.4)) / count, width, height, r);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a + (i % 2 ? 0.17 : -0.2));
      ctx.scale(scale, scale);
      ctx.fillStyle = "#34513c";
      ctx.fillRect(-1.5, 0, 3, 4);
      ctx.shadowColor = colors[i % 4];
      ctx.shadowBlur = 4;
      ctx.fillStyle = colors[i % 4];
      ctx.beginPath();
      ctx.ellipse(0, 6.1, 2.2, 3.6, 0, 0, 2 * Math.PI);
      ctx.fill();
      ctx.restore();
    }
    const occupied = [];
    for (const [edge, kind, size, fraction] of sprigs) {
      const im = art("sprig-" + kind + "-" + size);
      if (!im) continue;
      const vertical = edge === "left" || edge === "right",
        side = vertical ? height : width;
      const length = Math.max(0, Math.min(side - 18 * scale, sizes[size] * scale));
      if (!length) continue;
      const center = Math.min(
        side - length / 2 - 7 * scale,
        Math.max(length / 2 + 7 * scale, side * fraction),
      );
      const decorated = ["baubles", "gift", "berries", "cane"].includes(kind);
      const thick = (decorated ? 50 : 28) * scale;
      const x = vertical
        ? edge === "right"
          ? width - 16 * scale
          : -12 * scale
        : center - length / 2;
      const y = vertical
        ? center - length / 2
        : edge === "bottom"
          ? height - thick + 6 * scale
          : -7 * scale;
      ctx.drawImage(im, x, y, vertical ? thick : length, vertical ? length : thick);
      if (edge === "top") occupied.push([x, x + length]);
    }
    for (const [i, fraction] of [0.12, 0.47, 0.82].entries()) {
      const im = art("drift" + i);
      if (!im) continue;
      const size = Math.min(width * (i === 1 ? 0.19 : 0.13), 172 * scale),
        x = width * fraction - size / 2;
      if (occupied.some(([a, b]) => x < b + 4 && x + size > a - 4)) continue;
      const thick = Math.min(16 * scale, (size * im.height) / im.width);
      ctx.drawImage(im, x, -thick * 0.35, size, thick);
    }
  }
  const resize = new ResizeObserver(schedule);
  const observer = new MutationObserver((changes) => {
    if (
      changes.some(
        (c) =>
          c.type === "attributes" ||
          [...c.addedNodes, ...c.removedNodes].some(
            (n) => n.nodeType === 1 && n.tagName !== "CANVAS",
          ),
      )
    )
      schedule();
  });
  function sync() {
    scheduled = 0;
    if (!active) return;
    const visible = new Set();
    for (const [selector, ...sprigs] of frames) {
      const host = document.querySelector(selector);
      if (!host?.isConnected || !host.getClientRects().length || host.closest("[hidden]")) continue;
      if (document.body.dataset.screen === "arena" && !host.closest("dialog[open]")) continue;
      visible.add(host);
      let current = canvases.get(host);
      if (!current) {
        const canvas = document.createElement("canvas");
        canvas.className = "winter-edges";
        canvas.setAttribute("aria-hidden", "true");
        current = { canvas, position: host.style.position, key: "" };
        canvases.set(host, current);
        if (getComputedStyle(host).position === "static") host.style.position = "relative";
        resize.observe(host);
      }
      if (!current.canvas.isConnected) host.append(current.canvas);
      const key = [
        host.clientWidth,
        host.clientHeight,
        innerWidth,
        devicePixelRatio,
        artRevision,
      ].join("/");
      if (key === current.key) continue;
      current.key = key;
      draw(host, current.canvas, sprigs);
    }
    for (const [host, state] of canvases) if (!visible.has(host)) remove(host, state);
  }
  function remove(host, state) {
    state.canvas.remove();
    host.style.position = state.position;
    resize.unobserve(host);
    canvases.delete(host);
  }
  window.KillexWinterDecor = {
    setActive(value) {
      if (active === value) return;
      active = value;
      if (value) {
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["open", "hidden", "data-screen"],
        });
        addEventListener("resize", schedule);
        schedule();
      } else {
        cancelAnimationFrame(scheduled);
        scheduled = 0;
        observer.disconnect();
        resize.disconnect();
        removeEventListener("resize", schedule);
        for (const [host, state] of canvases) remove(host, state);
        images.clear();
      }
    },
  };
})();
