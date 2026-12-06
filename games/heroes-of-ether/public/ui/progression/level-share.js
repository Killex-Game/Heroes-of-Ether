/* Персональная открытка собирается только при открытии предпросмотра. */
"use strict";
window.KillexLevelBanner = async function makeLevelBanner(level, skinId) {
  const load = async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  };
  const [hall, hero, logo] = await Promise.all([
    load("assets/achievements/banner.webp"),
    load(skinId === "ether-cartographer"
      ? "assets/profile/level-share/ether-cartographer.webp"
      : window.KillexIdentity.skinSource(skinId, 1024)),
    load("assets/service/heroes-of-ether-logo.webp"),
    document.fonts.load('800 124px "Inter"', "Новый уровень! 0123456789"),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  const scale = Math.max(canvas.width / hall.width, canvas.height / hall.height);
  const hallWidth = hall.width * scale;
  ctx.drawImage(hall, (canvas.width - hallWidth) * .84, 0, hallWidth, hall.height * scale);
  const shade = ctx.createLinearGradient(0, 0, 720, 60);
  shade.addColorStop(0, "rgba(20,28,56,.78)");
  shade.addColorStop(.64, "rgba(25,34,62,.62)");
  shade.addColorStop(1, "rgba(25,34,62,0)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 720, canvas.height);

  const extended = skinId === "ether-cartographer";
  let portraitScale = 1125 / hero.height, portraitTop = 52;
  if (!extended) {
    // Locate the lower body's widest section before its rounded cutout turns inward.
    // Sampling is confined to sharing, including custom portraits of other aspect ratios.
    const mask = document.createElement("canvas");
    const side = 96;
    mask.width = mask.height = side;
    const probe = mask.getContext("2d", {willReadFrequently:true});
    probe.drawImage(hero, 0, 0, side, side);
    const pixels = probe.getImageData(0, 0, side, side).data;
    const spans = [];
    for (let y = 0; y < side; y++) {
      let first = side, last = -1;
      for (let x = 0; x < side; x++) {
        if (pixels[4 * (y * side + x) + 3] < 120) continue;
        first = Math.min(first, x);
        last = x;
      }
      spans.push(Math.max(0, last - first + 1));
    }
    const top = spans.findIndex(span => span >= 3);
    const bottom = spans.findLastIndex(span => span >= 3);
    let cut = 0.8;
    if (bottom > top) {
      const lower = top + Math.round((bottom - top) * 0.56);
      const upper = top + Math.round((bottom - top) * 0.82);
      const widths = spans.slice(lower, upper + 1);
      const widest = Math.max(...widths);
      // For a straight edge keep more torso. On a curve, stop before the narrowing.
      cut = (lower + widths.findLastIndex(span => span >= widest - 1) + 0.5) / side;
    }
    portraitScale = Math.min(1100 / hero.height, 1150 / hero.width);
    portraitTop = canvas.height - cut * hero.height * portraitScale;
  }
  const width = hero.width * portraitScale, height = hero.height * portraitScale;
  ctx.drawImage(hero, (extended ? 764 : 886) - width / 2, portraitTop, width, height);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#fff3d5";
  ctx.font = '750 48px "Inter", Arial, sans-serif';
  ctx.fillText("Новый уровень!", 52, 305);
  const digits = level.toLocaleString("ru-RU");
  // Fixed cells also work in canvas engines which ignore font-face numeric features.
  const units = [...digits].reduce((width, digit) => width + (/\d/.test(digit) ? .68 : .26), 0);
  const size = Math.min(124, Math.floor(435 / units));
  ctx.font = '800 ' + size + 'px "Inter", Arial, sans-serif';
  const gold = ctx.createLinearGradient(0, 315, 0, 488);
  gold.addColorStop(0, "#fff4c9");
  gold.addColorStop(.62, "#ffd37b");
  gold.addColorStop(1, "#e69a3e");
  ctx.fillStyle = gold;
  ctx.shadowColor = "rgba(8,14,33,.55)";
  ctx.shadowOffsetY = 4;
  ctx.shadowBlur = 7;
  ctx.textAlign = "center";
  let x = 50;
  for (const digit of digits) {
    const step = size * (/\d/.test(digit) ? .68 : .26);
    if (/\d/.test(digit)) ctx.fillText(digit, x + step / 2, 482);
    x += step;
  }
  ctx.shadowColor = "transparent";
  ctx.drawImage(logo, 42, canvas.height - 34 - 224 * logo.height / logo.width, 224, 224 * logo.height / logo.width);
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(Error("Не удалось собрать баннер")), "image/png",
  ));
};
