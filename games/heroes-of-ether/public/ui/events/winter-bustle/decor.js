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
  // Coalesce changes before layout and measure the rims once the browser has laid out the page.
  const afterLayout = new ResizeObserver(sync);
  const schedule = () => {
    if (active && !scheduled) scheduled = requestAnimationFrame(() => afterLayout.observe(document.documentElement));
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
  const snowSeat = [0.80, 0.74, 0.74]; // Lower contour, excluding hanging icicles.
  const decorations = frames.map(([selector, ...sprigs]) => ({
    selector, sprigs, assets: snow.concat(sprigs.map(([, kind, size]) => "sprig-" + kind + "-" + size)),
  }));
  const windowSelector = 'dialog[open]:not(.joker-event-layer,.winter-unwrapping), [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])';
  const defaultSprigs = [["top", "baubles", "medium", 0.36], ["bottom", "bottom", "short", 0.78]];
  const windowFrame = { sprigs: defaultSprigs, assets: snow.concat(["sprig-baubles-medium", "sprig-bottom-short"]) };
  const lightsOnly = { sprigs: [], assets: [], withSnow: false };
  const lightsOnlyWindows = "#eventsDialog, #petsDialog, .pet-confirm, #hallOfFameDialog, .hall-detail-dialog, .winter-lobby-tops";
  function* frameHosts() {
    if (document.querySelector('#personalDialog[open][data-required="true"]')) return;
    const treeLobby = document.body.dataset.winter === "true" && !document.getElementById("lobby")?.hidden;
    const arena = document.body.dataset.screen === "arena";
    for (const frame of arena ? [] : decorations) {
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
      if (!host.closest("[hidden],dialog:not([open])")) requestArt(assets);
    }
  }
  // Match CSS corner radii including square corners, percentages and asymmetric panels.
  function rimGeometry(style, w, h, lobby) {
    const inset = side => lobby ? (parseFloat(style.insetInlineStart) + parseFloat(style[side]) / 2) : Math.max(0.75, parseFloat(style[side]) / 2);
    const left = inset("borderLeftWidth"), top = inset("borderTopWidth");
    const right = inset("borderRightWidth"), bottom = inset("borderBottomWidth");
    const width = w - left - right, height = h - top - bottom;
    const px = (value, axis) => parseFloat(value) * (value.endsWith("%") ? axis / 100 : 1);
    const corner = (value, dx, dy) => {
      const [x,y = x] = value.split(" ");
      return {x:Math.max(0, px(x,w) - (lobby ? parseFloat(style.borderLeftWidth) / 2 : dx)), y:Math.max(0, px(y,h) - (lobby ? parseFloat(style.borderTopWidth) / 2 : dy))};
    };
    const radii = [corner(style.borderTopLeftRadius,left,top), corner(style.borderTopRightRadius,right,top),
      corner(style.borderBottomRightRadius,right,bottom), corner(style.borderBottomLeftRadius,left,bottom)];
    const [tl,tr,br,bl] = radii;
    const fit = Math.min(1, width/(tl.x+tr.x), width/(bl.x+br.x), height/(tl.y+bl.y), height/(tr.y+br.y));
    for (const point of radii) {
      point.x *= fit;
      point.y *= fit;
      if (!point.x || !point.y) point.x = point.y = 0;
    }
    const sides = [width-tl.x-tr.x, height-tr.y-br.y, width-br.x-bl.x, height-bl.y-tl.y];
    const corners = [tr,br,bl,tl];
    // Quarter ellipse lengths set lamp spacing. Their centers follow the exact CSS ellipse.
    const arcs = corners.map(({x,y}) => Math.PI / 4 * (3*(x+y) - Math.sqrt((3*x+y)*(x+3*y))));
    const perimeter = sides.reduce((total,len,i) => total + len + arcs[i], 0);
    function pointAt(distance) {
      for (let i=0; i<4; i++) {
        if (distance <= sides[i]) {
          if (i===0) return [tl.x + distance, 0, 0];
          if (i===1) return [width, tr.y + distance, Math.PI/2];
          if (i===2) return [width - br.x - distance, height, Math.PI];
          return [0, height - bl.y - distance, -Math.PI/2];
        }
        distance -= sides[i];
        if (arcs[i] > 0 && distance <= arcs[i]) {
          const {x,y} = corners[i];
          const angle = (i-1 + distance/arcs[i]) * Math.PI/2;
          const cx = i < 2 ? width-x : x, cy = i===0 || i===3 ? y : height-y;
          return [cx+x*Math.cos(angle), cy+y*Math.sin(angle), Math.atan2(y*Math.cos(angle), -x*Math.sin(angle))];
        }
        distance -= arcs[i];
      }
      return [tl.x, 0, 0];
    }
    return {left, top, width, height, radii, perimeter, pointAt};
  }
  // Fraction through the short axis at the center of the needles. Fruit and ribbons hang off-axis.
  const needleAxis = {baubles:.45, berries:.52, bottom:.57, cane:.44, gift:.48, left:.41, right:.41, top:.58};
  function draw(host, canvas, sprigs, w, h, gutter, rightGutter, modalSpace, withSnow, rim, scale, pixelRatio) {
    if (w <= 4 || h <= 4) return;
    // Bound the backing store of large top-layer windows on high-density screens.
    const area = (w + gutter + rightGutter) * (h + 2 * gutter);
    const density = Math.min(2, pixelRatio, Math.sqrt(2400000 / area));
    canvas.width = Math.round((w + gutter + rightGutter) * density);
    canvas.height = Math.round((h + 2 * gutter) * density);
    const ctx = canvas.getContext("2d");
    ctx.scale(density, density);
    const {width, height, perimeter, radii} = rim;
    ctx.translate(rim.left + gutter, rim.top + gutter);
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, radii);
    ctx.lineWidth = 2.2 * scale;
    ctx.strokeStyle = "#294a36";
    ctx.stroke();
    ctx.lineWidth = 0.7 * scale;
    ctx.strokeStyle = "#a5ae80";
    ctx.stroke();
    const count = Math.max(4, Math.round(perimeter / (65 * scale)));
    const lampScale = h <= 52 ? scale * 0.72 : scale;
    for (let i = 0; i < count; i++) {
      const [x, y, a] = rim.pointAt((perimeter * (i + 0.4)) / count);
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
      const axis = needleAxis[kind], near = edge === "top" || edge === "left";
      const outsideFraction = near ? axis : 1 - axis;
      const available = modalSpace ? modalSpace[edge] + 1 : Infinity;
      const maxLength = available / (aspect * outsideFraction);
      const [tl,tr,br,bl] = radii;
      const start = ({top:tl.x, right:tr.y, bottom:bl.x, left:tl.y})[edge];
      const end = side - ({top:tr.x, right:br.y, bottom:br.x, left:bl.y})[edge];
      // On short buttons keep the centered needles within the free space above the label.
      const labelLimit = !vertical && host.tagName === "BUTTON" && h <= 52
        ? .16 * h / ((1 - outsideFraction) * aspect) : Infinity;
      const length = Math.min(end - start, sizes[size] * scale, maxLength, labelLimit);
      if (length < Math.min(120, sizes.short * scale * 0.85)) continue;
      const center = Math.min(end - length / 2, Math.max(start + length / 2, side * fraction));
      const thick = length * aspect;
      const x = vertical ? (edge === "right" ? width : 0) - thick * axis : center - length / 2;
      const y = vertical ? center - length / 2 : (edge === "bottom" ? height : 0) - thick * axis;
      ctx.drawImage(im, x, y, vertical ? thick : length, vertical ? length : thick);
      if (edge === "top") occupied.push([x, x + length]);
    }
    if (!withSnow) return;
    for (const [i, fraction] of [0.12, 0.47, 0.82].entries()) {
      const im = art("drift" + i);
      if (!im) continue;
      const corner = Math.max(radii[0].x, radii[1].x) + 2 * scale;
      const aspect = im.naturalHeight / im.naturalWidth;
      const availableAbove = modalSpace ? modalSpace.top : gutter || rim.top;
      const size = Math.min(width * (i === 1 ? 0.26 : 0.19), 212 * scale, width - 2 * corner,
        20 * scale / aspect, availableAbove / (aspect * snowSeat[i]));
      if (size * aspect < 2) continue;
      const x = Math.max(corner, Math.min(width - corner - size, width * fraction - size / 2));
      if (occupied.some(([a, b]) => x < b + 4 && x + size > a - 4)) continue;
      const thick = size * aspect;
      const top = (gutter ? -rim.top : 0) - thick * snowSeat[i];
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
      if (document.body.dataset.screen === "arena" && change.target.closest?.("#arena") &&
          change.type === "attributes" && !change.target.matches("dialog,[role=dialog],[role=alertdialog]") &&
          !canvases.has(change.target) && !change.target.querySelector(windowSelector)) continue;
      if (change.type === "attributes" || Array.from(change.addedNodes).some(containsFrame) ||
          Array.from(change.removedNodes).some(containsFrame) ||
          (canvases.has(change.target) && !canvases.get(change.target).canvas.isConnected)) {
        schedule();
        return;
      }
    }
  });
  function sync() {
    afterLayout.disconnect();
    scheduled = 0;
    if (!active) return;
    const visible = new Set();
    const paints = [], updates = [];
    const scale = Math.min(1, Math.max(0.46, innerWidth / 1680)), pixelRatio = devicePixelRatio || 1;
    // Measure the whole screen before attaching, positioning or resizing any canvas.
    for (const [host, {sprigs, assets, withSnow = true}] of frameHosts()) {
      if (visible.has(host) || !host.isConnected || host.closest("[hidden]") || !host.getClientRects().length) continue;
      if (document.body.dataset.screen === "arena" && !host.closest(windowSelector)) continue;
      visible.add(host);
      let current = canvases.get(host);
      const outside = host.id !== "lobby" && !host.closest("dialog") && host.offsetParent;
      const modal = host instanceof HTMLDialogElement;
      const parent = outside || host;
      const gutter = outside || modal ? Math.ceil(38 * scale) : 0;
      if (!current) {
        const canvas = document.createElement("canvas");
        canvas.className = "winter-edges";
        canvas.setAttribute("aria-hidden", "true");
        current = { canvas, adjustedPosition: false, position: "", key: "" };
        canvases.set(host, current);
        resize.observe(host);
      }
      const attach = current.canvas.parentElement !== parent;
      const positionHost = attach && !outside && getComputedStyle(host).position === "static";
      let bounds;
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
        bounds = {
          left: rect.left / zoom - gutter + "px", top: rect.top / zoom - gutter + "px",
          width: w + 2 * gutter + "px", height: h + 2 * gutter + "px",
        };
      } else if (outside) {
        const target = host.getBoundingClientRect(), container = parent.getBoundingClientRect();
        const scaleX = container.width / parent.offsetWidth || 1, scaleY = container.height / parent.offsetHeight || 1;
        const left = (target.left - container.left) / scaleX - parent.clientLeft + parent.scrollLeft;
        const top = (target.top - container.top) / scaleY - parent.clientTop + parent.scrollTop;
        w = Math.round(target.width / scaleX);
        h = Math.round(target.height / scaleY);
        rightGutter = Math.max(0, Math.min(gutter,
          Math.floor((document.documentElement.clientWidth - target.right) / scaleX)));
        bounds = { left: left - gutter + "px", top: top - gutter + "px",
          width: w + gutter + rightGutter + "px", height: h + 2 * gutter + "px" };
      }
      const key = [
        w, h, gutter, rightGutter,
        ...(modalSpace ? Object.values(modalSpace).map(Math.floor) : []),
        innerWidth,
        devicePixelRatio,
        withSnow, requestArt(assets),
      ].join("/");
      const placement = bounds ? bounds.left + "/" + bounds.top + "/" + bounds.width + "/" + bounds.height : "";
      const paint = attach || key !== current.key;
      if (!paint && placement === current.placement) continue;
      const lobby = host.id === "lobby";
      const rim = paint && rimGeometry(getComputedStyle(host, lobby ? "::before" : null), w, h, lobby);
      if (paint) paints.push(() => {
        draw(host, current.canvas, sprigs, w, h, gutter, rightGutter, modalSpace, withSnow, rim, scale, pixelRatio);
        current.key = key;
      });
      updates.push(() => {
        if (attach) {
          if (positionHost) {
            current.position = host.style.position;
            current.adjustedPosition = true;
            host.style.position = "relative";
            // A newly positioned ancestor may become another panel's offset parent.
            schedule();
          }
          current.canvas.removeAttribute("style");
          parent.append(current.canvas);
        }
        if (bounds && (attach || placement !== current.placement)) Object.assign(current.canvas.style, bounds);
        current.placement = placement;
      });
    }
    for (const paint of paints) paint();
    for (const update of updates) update();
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
          attributeFilter: ["open", "hidden", "role", "data-screen", "data-required"],
        });
        addEventListener("resize", schedule);
        schedule();
      } else {
        cancelAnimationFrame(scheduled);
        scheduled = 0;
        observer.disconnect();
        resize.disconnect();
        afterLayout.disconnect();
        removeEventListener("resize", schedule);
        for (const [host, state] of canvases) remove(host, state);
        images.clear();
      }
    },
  };
})();
