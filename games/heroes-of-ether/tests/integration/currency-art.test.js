"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {once} = require("node:events");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {serveStatic} = require("../../src/server/http/static-file-server");
const progressionArt = require("../../public/shared/progression-asset-paths");
const products = require("../../public/shared/virtual-product-catalog");
const {temporary} = require("../temp");

test("saved currency IDs resolve to the current ether artwork through both new and historical URLs", async t => {
  const root = fs.realpathSync(temporary(t, "ether-art"));
  const pairs = [];
  assert.equal(progressionArt.currencyKey("bucks"), "ether");
  for (const currency of ["coins","crystals"]) assert.equal(progressionArt.currencyKey(currency), currency);
  for (const size of [64,128,256]) pairs.push([
    "/assets/menu-icons/"+size+"/currency_bucks.webp", "/assets/menu-icons/"+size+"/currency_ether.webp",
  ]);
  for (const item of products.currencies.bucks.packages) {
    const product = products.get("bucks:"+item.id);
    assert.match(product.icon, /currency-packs\/ether-original\//);
    assert.equal(product.currency, "bucks");
    pairs.push(["/assets/currency-packs/v1/bucks-"+item.id+".webp", "/assets/currency-packs/ether-v1/"+item.id+".webp"]);
  }
  assert.equal(pairs.length,9);
  const server = http.createServer((req,res) => serveStatic(req,res,root));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:"+server.address().port;
  for (const [oldUrl,newUrl] of pairs) {
    const file = path.join(root,newUrl);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,newUrl);
    for (const url of [oldUrl,newUrl]) {
      const response = await fetch(base+url+"?v=1");
      assert.equal(response.status,200,url);
      assert.equal(response.headers.get("content-type"),"image/webp");
      assert.equal(await response.text(),newUrl);
    }
  }
});
