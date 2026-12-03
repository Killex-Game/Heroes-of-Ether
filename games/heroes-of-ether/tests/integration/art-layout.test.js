const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const { serveStatic } = require("../../src/server/http/static-file-server");
const aliases = require("../../src/server/http/legacy-art-paths.json");
const redirects = require("../../src/server/http/legacy-ui-paths.json");
const accessories = require("../../public/shared/accessory-catalog");
const menu = require("../../public/shared/lobby-menu-art");
const progression = require("../../public/shared/progression-asset-paths");
const products = require("../../public/shared/virtual-product-catalog");
const root = fs.realpathSync(path.join(__dirname, "../../public"));
function exists(url) {
  const name = url.split("?")[0].replace(/^\/+/, "");
  assert.ok(fs.statSync(path.join(root, name)).isFile(), name);
}
test("catalogues resolve all currencies, accessory slots and menu buttons to existing artwork", () => {
  for (const item of accessories.items) {
    assert.ok(item.icon.startsWith("assets/accessories/" + item.slot + "s/"), item.id);
    exists(item.icon);
  }
  for (const [id, category] of Object.entries(products.currencies)) {
    for (const size of [64,128]) exists("assets/currencies/" + progression.currencyKey(id) + "/icon-" + size + ".webp");
    for (const pack of category.packages) exists(products.get(id + ":" + pack.id).icon);
  }
  for (const theme of menu.themes) {
    for (const icon of Object.values(menu.buttons)) exists(menu.source(theme,icon));
  }
});
test("cached clients and stored reward artwork receive the canonical bytes and content type", async t => {
  const server = http.createServer((req,res) => serveStatic(req,res,root));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const types = {".webp":"image/webp",".svg":"image/svg+xml",".png":"image/png",".mp3":"audio/mpeg",".wav":"audio/wav",".jpg":"image/jpeg"};
  for (const [from,to] of Object.entries(aliases)) {
    const response = await fetch(base + from + "?art=old");
    assert.equal(response.status,200,from);
    assert.equal(response.headers.get("content-type"),types[path.extname(to)],from);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(fs.readFileSync(path.join(root,to))),from);
  }
  for (const [from,to] of Object.entries(redirects)) {
    const response = await fetch(base + from + "?art=stored", {redirect:"manual"});
    assert.equal(response.status,307,from);
    assert.equal(response.headers.get("location"),to + "?art=stored",from);
  }
});
