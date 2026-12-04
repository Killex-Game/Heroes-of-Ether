/* Сглаживание, поворот и рисование летящих и удерживаемых бустеров. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexProjectiles = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  // Ось от крепления/рукоятки к рабочей части на текущей иллюстрации (Y направлен вниз).
  // У крюка рабочая часть снизу слева, у шила — острие сверху справа.
  // Остальные, ненаправленные предметы сохраняют вертикаль.
  const nativeAngles = {
    rocket: -Math.PI / 4,
    warheads: -Math.PI / 4,
    harpoon: -Math.PI / 4,
    hook: (Math.PI * 3) / 4,
    glove: -Math.PI / 3,
    axe: -Math.PI / 3,
    knuckles: -Math.PI / 3,
    fire: Math.PI / 2,
    pet_fire: Math.PI / 2,
    pet_claw: -Math.PI / 4,
    pet_glove: -Math.PI / 4,
    fire_sword: -Math.PI / 4,
    awl: -Math.PI / 4,
  };
  const spinning = new Set([
    "cake",
    "magician_card",
    "fire_sword",
    "nut",
    "rose",
    "freeze",
    "web",
    "mine",
    "lock",
    "axe",
    "stone",
    "poison",
    "mega_poison",
  ]);
  // Rocket artwork has wide transparent margins; the snowball fills its entire tile.
  const flightScale = { rocket: 1.5, warheads: 1.5, snowball: 0.68 };
  function appearance(shot, scale, reducedMotion = false) {
    const landed = shot.landed === true;
    const maxSize = landed ? 48 : 38;
    const size = shot.held
      ? shot.imageSize || shot.length / 1.1
      : clamp(maxSize * scale, landed ? 30 : 22, maxSize) / scale *
        (landed ? 1 : flightScale[shot.boosterId] || 1);
    const rotation =
      spinning.has(shot.boosterId) && !landed && !reducedMotion
        ? ((shot.spinMs || 0) * Math.PI * 2) / 3600
        : !landed && Object.hasOwn(nativeAngles, shot.boosterId)
          ? shot.heading - nativeAngles[shot.boosterId]
          : 0;
    return { size, rotation };
  }
  class Motion {
    constructor() {
      this.states = new Map();
    }
    clear() {
      this.states.clear();
    }
    sample(state, now) {
      const t = clamp((now - state.receivedAt) / state.duration, 0, 1);
      return {
        ...state.shot,
        x: state.fromX + (state.shot.x - state.fromX) * t,
        y: state.fromY + (state.shot.y - state.fromY) * t,
        heading: state.heading,
        spinMs:
          state.spinMs +
          (state.shot.moving !== false && !state.shot.landed
            ? clamp(now - state.receivedAt, 0, 250)
            : 0),
      };
    }
    sync(shots, now) {
      const alive = new Set();
      for (const shot of shots) {
        if (
          !shot ||
          typeof shot.id !== "string" ||
          typeof shot.boosterId !== "string" ||
          !Number.isFinite(shot.x) ||
          !Number.isFinite(shot.y)
        )
          continue;
        alive.add(shot.id);
        const old = this.states.get(shot.id),
          previous = old && this.sample(old, now);
        const dx = Number.isFinite(shot.dx) ? shot.dx : old ? shot.x - old.shot.x : 0;
        const dy = Number.isFinite(shot.dy) ? shot.dy : old ? shot.y - old.shot.y : 0;
        const heading = Math.hypot(dx, dy) > 0.0001 ? Math.atan2(dy, dx) : old?.heading || 0;
        // В точке отражения или приземления не срезаем поворот сглаживанием.
        const snap =
          !old ||
          shot.landed ||
          shot.moving === false ||
          shot.motionVersion !== old.shot.motionVersion ||
          Math.cos(heading - old.heading) < 0.5;
        this.states.set(shot.id, {
          shot: { ...shot },
          heading,
          spinMs: previous?.spinMs || 0,
          receivedAt: now,
          duration: clamp(old ? now - old.receivedAt : 50, 16, 100),
          fromX: snap ? shot.x : previous.x,
          fromY: snap ? shot.y : previous.y,
        });
      }
      for (const id of this.states.keys()) if (!alive.has(id)) this.states.delete(id);
    }
    values(now) {
      return [...this.states.values()].map((s) => this.sample(s, now));
    }
  }
  class Renderer {
    constructor() {
      this.motion = new Motion();
      this.icons = new Map();
      this.images = new Map();
    }
    clear() {
      this.motion.clear();
    }
    setCatalog(items) {
      const rocket = items.find((item) => item.id === "rocket");
      for (const item of items)
        if ((item.target === "direction" || item.kind === "vortex") && item.icon) {
          // Один бустер выпускает семь отдельных ракет; в полёте не рисуем целый залп на каждой.
          const url = item.id === "warheads" && rocket ? rocket.icon : item.icon;
          this.icons.set(item.id, url);
          if (item.id !== "snowball") this.loadIcon(item.id, url);
        }
    }
    loadIcon(id, url) {
      if (this.images.has(url)) return;
      const img = new Image();
      this.images.set(url, img);
      img.onload = () => {
        // Один раз уменьшаем исходную картинку для частой отрисовки на Canvas.
        const tile = document.createElement("canvas");
        tile.width = tile.height = 128;
        const context = tile.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        context.imageSmoothingQuality = "high";
        const ratio = Math.min(128 / img.naturalWidth, 128 / img.naturalHeight);
        const w = img.naturalWidth * ratio,
          h = img.naturalHeight * ratio;
        context.drawImage(img, (128 - w) / 2, (128 - h) / 2, w, h);
        this.images.set(url, tile);
      };
      img.src = (["fire","pet_fire","rocket","warheads","snowball"].includes(id)) && globalThis.KillexArtRevision
        ? globalThis.KillexArtRevision.url(url) : url;
    }
    sync(shots, now) {
      this.motion.sync(shots, now);
    }
    draw(
      ctx,
      {
        now,
        scale,
        left,
        top,
        right,
        bottom,
        reducedMotion = false,
        shots = null,
        bodyFor = () => null,
        ownerFor = () => null,
      },
    ) {
      for (const shot of shots || this.motion.values(now)) {
        // Only the drawing position changes. Keep the snapshot immutable
        // without cloning every projectile on every rendered frame.
        let x = shot.x, y = shot.y;
        if (shot.boosterId === "laser" && shot.partId) {
          const source = bodyFor(shot.ownerId, shot.partId);
          if (source) { x = source.x + source.radius * shot.dx; y = source.y + source.radius * shot.dy; }
        }
        if (shot.followPart) {
          const part = bodyFor(shot.ownerId, shot.partId);
          if (!part) continue;
          x = part.x;
          y = part.y;
        }
        if (shot.followOwner) {
          const owner = ownerFor(shot.ownerId);
          if (!owner) continue;
          x = owner.x;
          y = owner.y;
        }
        if (shot.held) {
          const body = bodyFor(shot.ownerId, shot.partId);
          if (!body) continue;
          x = body.x + shot.dx * (body.radius + shot.length * 0.5);
          y = body.y + shot.dy * (body.radius + shot.length * 0.5);
        }
        const { size, rotation } = appearance(shot, scale, reducedMotion),
          margin = Math.max(size * 1.5, shot.areaRadius || 0, shot.beamLength || 0);
        if (
          x < left - margin ||
          x > right + margin ||
          y < top - margin ||
          y > bottom + margin
        )
          continue;
        ctx.save();
        ctx.translate(x, y);
        if (shot.boosterId === "laser") {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(shot.dx * shot.beamLength, shot.dy * shot.beamLength);
          ctx.lineCap = "round";
          ctx.lineWidth = 7;
          ctx.strokeStyle = "#e62238d9";
          ctx.stroke();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "#ffb5a4";
          ctx.stroke();
          if (shot.drainDistance > 0) {
            const length = shot.drainDistance;
            const count = Math.max(1, Math.ceil(length / 35));
            const phase = reducedMotion ? .5 : (now % 800) / 800;
            ctx.fillStyle = "#fff5d4";
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
              const d = length * (i + 1 - phase) / count;
              const px = shot.dx * d, py = shot.dy * d;
              ctx.moveTo(px + 2.3, py);
              ctx.arc(px, py, 2.3, 0, Math.PI * 2);
            }
            ctx.fill();
          }
          ctx.restore();
          continue;
        }
        if (shot.landed && shot.areaRadius > 0) {
          ctx.beginPath();
          ctx.arc(0, 0, shot.areaRadius, 0, Math.PI * 2);
          ctx.strokeStyle = "#a58ac477";
          ctx.lineWidth = 2 / scale;
          ctx.stroke();
        }
        // Вихрь обозначен в строке эффектов. Зона остаётся, большая копия над «T» не нужна.
        if (shot.boosterId === "vortex") {
          ctx.restore();
          continue;
        }
        ctx.rotate(rotation);
        const url = this.icons.get(shot.boosterId);
        if (url && !this.images.has(url)) this.loadIcon(shot.boosterId,url);
        const img = this.images.get(url);
        if (img && (img.complete === undefined || (img.complete && img.naturalWidth)))
          ctx.drawImage(img, -size / 2, -size / 2, size, size);
        else {
          // Загрузка изображения не делает снаряд невидимым.
          ctx.beginPath();
          ctx.arc(0, 0, size * 0.23, 0, Math.PI * 2);
          ctx.fillStyle = "#b49bd0";
          ctx.fill();
          ctx.strokeStyle = "#e9d7ae";
          ctx.lineWidth = 1.2 / scale;
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }
  return { Motion, Renderer, appearance };
});
