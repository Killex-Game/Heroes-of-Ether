/* Подготовка графических ресурсов: import-generated-icons. */
"use strict";
// Только копирование и стандартное уменьшение PNG; рисунок не перерабатывается.
const fs = require("node:fs"),
  path = require("node:path"),
  sharp = require("sharp");
const root = path.resolve(__dirname, "../..");
async function main() {
  const [warheads] = process.argv.slice(2);
  if (!warheads) throw Error("Укажи исходный PNG Боеголовок.");
  const sources = path.join(root, "design/generated-icons-20261019");
  fs.mkdirSync(sources, { recursive: true });
  fs.copyFileSync(warheads, path.join(sources, "warheads.png"));
  for (const size of [64, 128, 256, 512]) {
    await sharp(warheads)
      .resize(size, size, { fit: "contain", background: "#00000000" })
      .webp({ lossless: true })
      .toFile(path.join(root, "public/assets/boosters/warheads/icons", size + ".webp"));
  }
  console.log("Боеголовки экспортированы.");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
