const fs=require("node:fs"),path=require("node:path");
const aliases=require("../../src/server/http/legacy-art-paths.json");

// These approved currency surfaces use the same source as their named theme.
function writePaletteSvg(publicRoot, target, svg) {
  const existing = aliases["/" + target];
  if (existing) {
    const canonical = existing.slice(1);
    if (!fs.existsSync(path.join(publicRoot, canonical))) throw Error("Missing shared surface: " + canonical);
    return canonical;
  }
  const file = path.join(publicRoot, target);
  fs.mkdirSync(path.dirname(file), { recursive:true });
  fs.writeFileSync(file, svg);
  return target;
}
module.exports = { writePaletteSvg };
