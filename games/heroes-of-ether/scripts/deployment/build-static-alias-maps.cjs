"use strict";
const fs = require("node:fs");
const art = require("../../src/server/http/legacy-art-paths.json");
const redirects = require("../../src/server/http/legacy-ui-paths.json");

// Run on the release workstation and install the result in nginx's http context.
function renderMap(name, fallback, entries) {
  const lines = ["map $uri $" + name + " {", "    default " + fallback + ";"];
  for (const [source, target] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b, "en"))) {
    if (![source, target].every(url => (url === "/favicon.ico" && url === source || /^\/(?:assets|ui|styles)\/[a-zA-Z0-9_./-]+$/.test(url)) &&
        !url.split("/").some(part => part === "." || part === "..")))
      throw new Error("Invalid public asset alias " + source);
    // Literal keys in nginx map ignore case. The canonical URL spelling is fixed by the catalogues.
    lines.push("    " + source + " " + target + ";");
  }
  lines.push("}");
  return lines.join("\n");
}
const config = [
  "map_hash_max_size 8192;",
  "map_hash_bucket_size 256;",
  renderMap("killex_art_path", "$uri", art),
  renderMap("killex_ui_redirect", '""', redirects),
  "",
].join("\n");
if (process.argv[2]) fs.writeFileSync(process.argv[2], config);
else process.stdout.write(config);
