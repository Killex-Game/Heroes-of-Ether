"use strict";
(() => {
  const directory = "assets/events/winter-bustle/",
    colors = ["#ffc472", "#f56854", "#ffe393", "#badf87"];
  const sizes = { short: 276, medium: 396, long: 516 };
  // Each entry follows one edge of the approved frame. Different edges keep the longer sprigs apart.
  const frames = [
    ['body[data-winter="true"] #lobby:not([hidden])'],
    [".profile-card", ["bottom", "gift", "medium", 0.53]],
    [".promo-products", ["left", "left", "short", 0.5]],
    [".promo-events", ["bottom", "baubles", "long", 0.5]],
    [".promo-offers"],
    ["#lobby .progress-experience", ["top", "cane", "medium", 0.79]],
    ["#boosterExchangeButton", ["top", "berries", "short", 0.58]],
    [".alchemy-recipe-overlay:not([hidden])", ["top", "cane", "medium", 0.52]],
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
  const schedule = () => {
    if (active && !scheduled) scheduled = requestAnimationFrame(sync);
  };
  function art(name) {
    if (!images.has(name)) {
      const im = new Image();
      im.onload = im.onerror = () => {
        if (images.get(name) !== im) return;
        schedule();
      };
      const revision = /-(medium|long)$/.test(name) ? "20261203-ornaments" : "20261203-rims";
      im.src = directory + name + ".webp?v=" + revision;
      images.set(name, im);
    }
    const im = images.get(name);
    return im.naturalWidth ? im : null;
  }
  const snow = ["drift0", "drift1", "drift2"];
  const decorations = frames.map(([selector, ...sprigs]) => ({
    selector, sprigs, assets: snow.concat(sprigs.map(([, kind, size]) => "sprig-" + kind + "-" + size)),
  }));
  const windowSelector = 'dialog[open]:not(.joker-event-layer), [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])';
  const defaultSprigs = [["top", "baubles", "medium", 0.36], ["bottom", "bottom", "short", 0.78]];
  const windowFrame = { sprigs: defaultSprigs, assets: snow.concat(["sprig-baubles-medium", "sprig-bottom-short"]) };
  const lightsOnly = { sprigs: [], assets: [], withSnow: false };
  const lightsOnlyWindows = "#eventsDialog, #petsDialog, .pet-confirm, #hallOfFameDialog, .hall-detail-dialog";
  function* frameHosts() {
    const treeLobby = document.body.dataset.winter === "true" && !document.getElementById("lobby")?.hidden;
    for (const frame of decorations) {
      const host = document.querySelector(frame.selector);
      if (host) yield [host, treeLobby ? lightsOnly : frame];
    }
    for (const host of document.querySelectorAll(windowSelector)) {
      yield [host, treeLobby || host.matches(lightsOnlyWindows) ? lightsOnly : windowFrame];
    }
  }
  function requestArt(assets) {
    let ready = 0;
    for (const name of assets) {
      if (art(name)) ready++;
    }
    return ready;
  }
  // The profile has enabled winter. Start visible rim images while its CSS is still loading.
  if (document.getElementById("winterShortcut")?.hidden === false) {
    for (const [host, {assets}] of frameHosts()) {
      if (host.getClientRects().length) requestArt(assets);
    }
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
  function draw(host, canvas, sprigs, w, h, gutter, rightGutter, modalSpace, withSnow) {
    if (w <= 4 || h <= 4) return;
    // Bound the backing store of large top-layer windows on high-density screens.
    const area = (w + gutter + rightGutter) * (h + 2 * gutter);
    const density = Math.min(2, devicePixelRatio || 1, Math.sqrt(2400000 / area)),
      scale = Math.min(1, Math.max(0.46, innerWidth / 1680));
    canvas.width = Math.round((w + gutter + rightGutter) * density);
    canvas.height = Math.round((h + 2 * gutter) * density);
    const ctx = canvas.getContext("2d");
    ctx.scale(density, density);
    const inset = host.id === "lobby" ? 8 : 2,
      r = Math.min(
        Math.max(5, parseFloat(getComputedStyle(host).borderTopLeftRadius) || 12),
        w / 3,
        h / 3,
      );
    ctx.translate(inset + gutter, inset + gutter);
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
    const lampScale = h <= 52 ? scale * 0.72 : scale;
    for (let i = 0; i < count; i++) {
      const [x, y, a] = edgePoint((perimeter * (i + 0.4)) / count, width, height, r);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a + (i % 2 ? 0.17 : -0.2));
      ctx.scale(lampScale, lampScale);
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
      const aspect = vertical ? im.width / im.height : im.height / im.width;
      // On an edge-to-edge phone dialog, keep the whole sprig in the available rim.
      const maxLength = modalSpace ? (modalSpace[edge] + inset + 12 * scale) / aspect : Infinity;
      const length = Math.max(0, Math.min(side - 18 * scale, sizes[size] * scale, maxLength));
      if (length < Math.min(120, sizes.short * scale * 0.85)) continue;
      const center = Math.min(
        side - length / 2 - 7 * scale,
        Math.max(length / 2 + 7 * scale, side * fraction),
      );
      const thick = length * aspect;
      // The tips touch the rim. Outside-mounted artwork leaves short control labels clear.
      // The candy hangs below the needles. Seat the needles themselves on the XP rim.
      const intrusion = modalSpace ? Math.max(thick * .35, thick - modalSpace[edge] - inset) :
        host.classList.contains("progress-experience") ? thick * .73 :
        gutter ? Math.min(4 * scale, thick * 0.22) :
        host.id === "lobby" ? thick * 0.8 : Math.min(10 * scale, thick / 2);
      const x = vertical
        ? edge === "right"
          ? width - intrusion
          : intrusion - thick
        : center - length / 2;
      const y = vertical
        ? center - length / 2
        : edge === "bottom"
          ? height - intrusion
          : intrusion - thick;
      ctx.drawImage(im, x, y, vertical ? thick : length, vertical ? length : thick);
      if (edge === "top") occupied.push([x, x + length]);
    }
    if (!withSnow) return;
    for (const [i, fraction] of [0.12, 0.47, 0.82].entries()) {
      const im = art("drift" + i);
      if (!im) continue;
      const corner = r + 2 * scale;
      const size = Math.min(width * (i === 1 ? 0.26 : 0.19), 212 * scale, width - 2 * corner);
      if (size <= 0) continue;
      const x = Math.max(corner, Math.min(width - corner - size, width * fraction - size / 2));
      if (occupied.some(([a, b]) => x < b + 4 && x + size > a - 4)) continue;
      const thick = Math.min(20 * scale, (size * im.height) / im.width);
      const desiredTop = (gutter ? -inset : 0) - thick * 0.44;
      const top = modalSpace ? Math.max(desiredTop, -modalSpace.top - inset) : desiredTop;
      ctx.drawImage(im, x, top, size, thick);
    }
  }
  const resize = new ResizeObserver(schedule);
  const trackedSelector = [windowSelector, ...decorations.map(frame => frame.selector)].join(",");
  function containsFrame(node) {
    return node.nodeType === 1 && node.tagName !== "CANVAS" &&
      (canvases.has(node) || node.matches(trackedSelector) ||
        (node.childElementCount > 0 && node.querySelector(trackedSelector)));
  }
  const observer = new MutationObserver((changes) => {
    if (scheduled) return;
    for (const change of changes) {
      if (change.type === "attributes" || Array.from(change.addedNodes).some(containsFrame) ||
          Array.from(change.removedNodes).some(containsFrame) ||
          (canvases.has(change.target) && !canvases.get(change.target).canvas.isConnected)) {
        schedule();
        return;
      }
    }
  });
  function sync() {
    scheduled = 0;
    if (!active) return;
    const visible = new Set();
    for (const [host, {sprigs, assets, withSnow = true}] of frameHosts()) {
      if (visible.has(host) || !host.isConnected || !host.getClientRects().length || host.closest("[hidden]")) continue;
      if (document.body.dataset.screen === "arena" && !host.closest(windowSelector)) continue;
      visible.add(host);
      let current = canvases.get(host);
      const outside = host.id !== "lobby" && !host.closest("dialog") && host.offsetParent;
      const modal = host instanceof HTMLDialogElement;
      const parent = outside || host;
      const gutter = outside || modal ? Math.ceil(38 * Math.min(1, Math.max(0.46, innerWidth / 1680))) : 0;
      if (!current) {
        const canvas = document.createElement("canvas");
        canvas.className = "winter-edges";
        canvas.setAttribute("aria-hidden", "true");
        current = { canvas, adjustedPosition: false, position: "", key: "" };
        canvases.set(host, current);
        resize.observe(host);
      }
      if (current.canvas.parentElement !== parent) {
        if (!outside && getComputedStyle(host).position === "static") {
          current.position = host.style.position;
          current.adjustedPosition = true;
          host.style.position = "relative";
        }
        current.canvas.removeAttribute("style");
        parent.append(current.canvas);
        current.key = "";
      }
      let w = host.clientWidth, h = host.clientHeight, rightGutter = gutter;
      let modalSpace;
      if (modal) {
        // Stay in the dialog's top layer, but outside its scrolling and clipping box.
        const rect = host.getBoundingClientRect();
        w = host.offsetWidth;
        h = host.offsetHeight;
        const zoom = rect.width / w || 1;
        modalSpace = {
          left: Math.max(0, rect.left / zoom), right: Math.max(0, (innerWidth - rect.right) / zoom),
          top: Math.max(0, rect.top / zoom), bottom: Math.max(0, (innerHeight - rect.bottom) / zoom),
        };
        Object.assign(current.canvas.style, {
          left: rect.left / zoom - gutter + "px", top: rect.top / zoom - gutter + "px",
          width: w + 2 * gutter + "px", height: h + 2 * gutter + "px",
        });
      } else if (outside) {
        const target = host.getBoundingClientRect(), container = parent.getBoundingClientRect();
        const scaleX = container.width / parent.offsetWidth || 1, scaleY = container.height / parent.offsetHeight || 1;
        const left = (target.left - container.left) / scaleX - parent.clientLeft + parent.scrollLeft;
        const top = (target.top - container.top) / scaleY - parent.clientTop + parent.scrollTop;
        w = Math.round(target.width / scaleX);
        h = Math.round(target.height / scaleY);
        rightGutter = Math.max(0, Math.min(gutter,
          Math.floor((document.documentElement.clientWidth - target.right) / scaleX)));
        Object.assign(current.canvas.style, { left: left - gutter + "px", top: top - gutter + "px",
          width: w + gutter + rightGutter + "px", height: h + 2 * gutter + "px" });
      }
      const key = [
        w, h, gutter, rightGutter,
        ...(modalSpace ? Object.values(modalSpace).map(Math.floor) : []),
        innerWidth,
        devicePixelRatio,
        withSnow, requestArt(assets),
      ].join("/");
      if (key === current.key) continue;
      current.key = key;
      draw(host, current.canvas, sprigs, w, h, gutter, rightGutter, modalSpace, withSnow);
    }
    for (const [host, state] of canvases) if (!visible.has(host)) remove(host, state);
  }
  function remove(host, state) {
    state.canvas.remove();
    if (state.adjustedPosition && host.style.position === "relative") host.style.position = state.position;
    resize.unobserve(host);
    canvases.delete(host);
  }
  window.KillexWinterDecor = {
    setActive(value) {
      if (active === value) return;
      active = value;
      document.body.classList.toggle("winter-trim-active", value);
      if (value) {
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["open", "hidden", "role", "data-screen"],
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
