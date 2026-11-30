/* Bounded raster caches. Only static painting is cached, never game state. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexBodyArt = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  class Tiles {
    constructor(maxPixels, maxEntries = 128) {
      this.maxPixels = maxPixels;
      this.maxEntries = maxEntries;
      this.entries = new Map();
      this.pixels = 0;
    }
    get(key, create) {
      let tile = this.entries.get(key);
      if (tile) this.entries.delete(key);
      else {
        tile = create();
        this.pixels += tile.canvas.width * tile.canvas.height;
      }
      this.entries.set(key, tile);
      while (
        this.entries.size > this.maxEntries ||
        (this.pixels > this.maxPixels && this.entries.size > 1)
      ) {
        const first = this.entries.keys().next().value,
          old = this.entries.get(first);
        this.pixels -= old.canvas.width * old.canvas.height;
        this.entries.delete(first);
        old.canvas.width = old.canvas.height = 0;
      }
      return tile;
    }
    clear() {
      for (const tile of this.entries.values()) tile.canvas.width = tile.canvas.height = 0;
      this.entries.clear();
      this.pixels = 0;
    }
  }
  // A visible working set larger than the cache must not evict itself on every
  // frame. Keep recently used portraits and draw non-admitted bodies directly.
  class BodyTiles extends Tiles {
    constructor(maxPixels, maxRasterPixels = 512 * 512) {
      super(maxPixels);
      this.maxRasterPixels = maxRasterPixels;
      this.frame = 0;
      this.rasterPixels = 0;
    }
    beginFrame() {
      this.frame++;
      this.rasterPixels = 0;
    }
    acquire(key, size, create) {
      const hit = this.entries.get(key);
      if (hit) {
        hit.usedFrame = this.frame;
        return super.get(key, create);
      }
      const cost = size * size;
      if (cost > this.maxPixels || this.rasterPixels + cost > this.maxRasterPixels) return null;
      let remainingPixels = this.pixels + cost,
        remainingEntries = this.entries.size + 1;
      const expired = [];
      for (const [id, tile] of this.entries) {
        if (remainingPixels <= this.maxPixels && remainingEntries <= this.maxEntries) break;
        if (tile.usedFrame >= this.frame - 1) continue;
        expired.push([id, tile]);
        remainingPixels -= tile.canvas.width * tile.canvas.height;
        remainingEntries--;
      }
      if (remainingPixels > this.maxPixels || remainingEntries > this.maxEntries) return null;
      for (const [id, tile] of expired) {
        this.pixels -= tile.canvas.width * tile.canvas.height;
        this.entries.delete(id);
        tile.canvas.width = tile.canvas.height = 0;
      }
      const tile = super.get(key, create);
      tile.usedFrame = this.frame;
      this.rasterPixels += cost;
      return tile;
    }
    clear() {
      super.clear();
      this.frame = 0;
      this.rasterPixels = 0;
    }
  }
  function paintBody(paint, size, skin, skinId, color, drawSkin, ready, giftVisual, overlay) {
    const r = size / 2;
    const gradient = paint.createRadialGradient(r * 0.7, r * 0.65, r * 0.04, r, r, r * 1.15);
    gradient.addColorStop(0, "#f3eafa");
    gradient.addColorStop(0.22, color);
    gradient.addColorStop(1, "#2a2447");
    paint.fillStyle = gradient;
    paint.beginPath();
    paint.arc(r, r, r, 0, Math.PI * 2);
    paint.clip();
    paint.fill();
    if (ready && !overlay) drawSkin(paint, skin, skinId, 0, 0, size, 1.13);
    globalThis.KillexGiftAppearance?.draw(paint, giftVisual, overlay, size);
  }
  class Renderer {
    constructor() {
      this.bodies = new BodyTiles(8 * 1024 * 1024, 1024 * 1024);
      this.nameMeasurements=new Map();
      globalThis.document?.fonts?.addEventListener("loadingdone",()=>this.nameMeasurements.clear());
      this.labels = new Tiles(4 * 1024 * 1024, 1024);
      this.fadeCanvas = null;
      globalThis.document?.fonts?.addEventListener("loadingdone", () => this.labels.clear());
    }
    clear() {
      this.bodies.clear();
      this.labels.clear();
      if (this.fadeCanvas) this.fadeCanvas.width = this.fadeCanvas.height = 0;
      this.fadeCanvas = null;
    }
    body(ctx, { x, y, radius, scale, density, skin, skinId, color, drawSkin, giftVisual }) {
      const ready = skin?.complete && skin.naturalWidth;
      const overlay = globalThis.KillexGiftAppearance?.image(giftVisual);
      // A small set of resolutions survives continuous camera zoom, unlike a
      // new clipped portrait for every interpolated radius and every part.
      const size = Math.min(
        2048,
        Math.max(64, 2 ** Math.ceil(Math.log2(radius * 2 * scale * density))),
      );
      const key = JSON.stringify([ready ? skin.currentSrc || skin.src : "", skinId, color, size, overlay ? giftVisual : ""]);
      const create = () => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const paint = canvas.getContext("2d", { willReadFrequently: true });
        paintBody(paint, size, skin, skinId, color, drawSkin, ready, giftVisual, overlay);
        return { canvas };
      };
      const tile = size <= 512 ? this.bodies.acquire(key, size, create) : null;
      if (tile) {
        ctx.drawImage(tile.canvas, x - radius, y - radius, radius * 2, radius * 2);
      } else if (ready && ctx.globalAlpha < 1) {
        // Entry/exit fades apply once to the whole portrait, not separately to
        // skin and background. One reusable GPU surface, at most 2048² pixels.
        const canvas = (this.fadeCanvas ||= document.createElement("canvas"));
        if (canvas.width < size || canvas.height < size) canvas.width = canvas.height = size;
        const paint = canvas.getContext("2d");
        paint.clearRect(0, 0, size, size);
        paint.save();
        paintBody(paint, size, skin, skinId, color, drawSkin, ready, giftVisual, overlay);
        paint.restore();
        ctx.drawImage(canvas, 0, 0, size, size, x - radius, y - radius, radius * 2, radius * 2);
      } else {
        // Preserve the source image, fit and full screen resolution. In
        // particular, do not create a large software canvas just to discard it.
        ctx.save();
        ctx.translate(x - radius, y - radius);
        ctx.scale((radius * 2) / size, (radius * 2) / size);
        paintBody(ctx, size, skin, skinId, color, drawSkin, ready, giftVisual, overlay);
        ctx.restore();
      }
    }
  nameLayout(ctx, player, displayed, x, scale, width) {
    const name = window.KillexIdentity.label(player);
    const medal = window.KillexIdentity.medalText(player);
    const available = x > 0 && x < width ? Math.max(12, 2 * Math.min(x, width - x) - 8) : Infinity;
    const layout = window.KillexArenaView.nameLayout(
      name,
      medal,
      displayed.radius,
      scale,
      (text, size) => {
        // Measure at one reference size. Camera/radius interpolation otherwise
        // creates hundreds of distinct font measurements each second.
        const font = "700 100px Inter, Arial, sans-serif",
          key = text;
        if (!this.nameMeasurements.has(key)) {
          ctx.font = font;
          this.nameMeasurements.set(key, ctx.measureText(text).width);
          if (this.nameMeasurements.size > 1024)
            this.nameMeasurements.delete(this.nameMeasurements.keys().next().value);
        }
        return (this.nameMeasurements.get(key) * size) / 100;
      },
      available,
    );
    return { name, medal, layout };
  }
    labelY(centerY,radius,scale){return centerY+radius*scale*0.28;}
    name(ctx,p,d,x,y,scale,width,pixelRatio,titleImage){
      const { name, medal, layout } = this.nameLayout(ctx,p,d,x,scale,width);
      const nameSize = layout.size;
      const nameX = x + layout.textOffset;
      this.text(
        ctx,
        name,
        nameX,
        y,
        nameSize,
        layout.textWidth,
        window.KillexIdentity.arenaNameColor(p.account),
        0.2,
        pixelRatio,
      );
      if (medal) {
        const badgeRadius = layout.badgeRadius,
          badgeX = x + layout.badgeOffset;
        const badgeArt = titleImage(p.title?.id);
        if (badgeArt?.complete && badgeArt.naturalWidth) {
          ctx.drawImage(
            badgeArt,
            badgeX - badgeRadius,
            y - badgeRadius,
            badgeRadius * 2,
            badgeRadius * 2,
          );
        } else {
          ctx.save();
          ctx.beginPath();
          ctx.arc(badgeX, y, badgeRadius, 0, Math.PI * 2);
          ctx.fillStyle = "#713b85";
          ctx.fill();
          ctx.strokeStyle = "#e2b75d";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.font = `bold ${nameSize * 0.53}px Inter, Arial, sans-serif`;
          ctx.fillStyle = "#fff5dd";
          ctx.fillText(medal, badgeX, y);
          ctx.restore();
        }
      }
      return nameSize;
    }
    mass(ctx,text,displayed,x,y,scale,pixelRatio,nameSize,effectsHeight){
    const massSize = Math.max(
      8,
      Math.min(22, window.KillexArenaView.nameSize(displayed.radius, scale) * 0.85),
    );
    const massY = y + nameSize * 0.5 + massSize * 0.65 + 2 + (effectsHeight ? effectsHeight + 6 : 0);
    const
      maxWidth = Math.max(12, displayed.radius * scale * 1.65);
    this.text(ctx, text, x, massY, massSize, maxWidth, "#fff1c7", 0.18, pixelRatio);
    }
    text(ctx, text, x, y, size, maxWidth, color, outline = 0.2, density = 1) {
      const reference = Math.max(32, Math.min(128, 2 ** Math.ceil(Math.log2(size * density)))),
        key = JSON.stringify([text, color, outline, reference]);
      const tile = this.labels.get(key, () => {
        const canvas = document.createElement("canvas"),
          paint = canvas.getContext("2d", { willReadFrequently: true });
        paint.font = `700 ${reference}px Inter, Arial, sans-serif`;
        const width = Math.min(4096, Math.ceil(paint.measureText(text).width)),
          pad = reference / 4;
        canvas.width = width + pad * 2;
        canvas.height = reference * 2;
        paint.font = `700 ${reference}px Inter, Arial, sans-serif`;
        paint.textAlign = "center";
        paint.textBaseline = "middle";
        paint.strokeStyle = "#25152ee6";
        paint.lineWidth = reference * outline;
        paint.strokeText(text, canvas.width / 2, canvas.height / 2, width);
        paint.fillStyle = color;
        paint.fillText(text, canvas.width / 2, canvas.height / 2, width);
        return { canvas, width };
      });
      const sy = size / reference,
        sx = Math.min(sy, maxWidth / Math.max(1, tile.width));
      const w = tile.canvas.width * sx,
        h = tile.canvas.height * sy;
      ctx.drawImage(tile.canvas, x - w / 2, y - h / 2, w, h);
    }
  }
  return { Tiles, BodyTiles, Renderer };
});
