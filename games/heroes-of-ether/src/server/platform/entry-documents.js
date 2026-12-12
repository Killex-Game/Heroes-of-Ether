"use strict";

const { documents, versions } = require("../../../public/shared/entry-documents");
const escapeText = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Standalone pages must work without the game, cookies, an account or JavaScript.
function render(key) {
  const { title, sections, date } = documents[key];
  const contents = sections.map(([heading], i) =>
    `<a href="#section-${i}">${escapeText(heading)}</a>`).join("\n");
  const body = sections.map(([heading, text], i) => {
    const paragraphs = text.split("\n\n").map(line => `<p>${escapeText(line)}</p>`).join("\n");
    return `<section id="section-${i}"><h2>${escapeText(heading)}</h2>${paragraphs}</section>`;
  }).join("\n");
  return `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Герои Эфира</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#10293b;color:#f8f2e4;font:17px/1.6 Inter,Arial,sans-serif;font-variant-numeric:lining-nums tabular-nums}main{max-width:760px;margin:auto;padding:32px 5% 48px;padding-inline:clamp(16px,5vw,36px)}h1,h2{color:#ffdc91;line-height:1.2;overflow-wrap:anywhere}h1{font-size:clamp(23px,5vw,36px)}h2{font-size:21px;margin:1.6em 0 .4em}p{margin:0}a{color:#ceeafa}small{color:#bdced9}footer{margin-top:32px;border-top:1px solid #53677a;padding-top:20px}
main{overflow-wrap:anywhere}p+p{margin-top:.85em}section{scroll-margin-top:1em}
details{margin-top:1em;padding:.6em 0;border-block:1px solid #53677a}summary{cursor:pointer;color:#ffdc91;font-weight:bold}
details a{display:block;padding:.3em 0}footer{display:flex;flex-wrap:wrap;gap:12px 24px;justify-content:space-between}
@media print{body{background:white;color:black;font-size:11pt}main{max-width:none;padding:0}h1,h2,small{color:black}h2{break-after:avoid}p{orphans:3;widows:3}main>a,details,footer{display:none}}
</style></head>
<body><main><a href="/">Герои Эфира</a><h1>${escapeText(title)}</h1>
<small>${escapeText(date)} · Редакция ${versions[key]}</small>
<details id="contents"><summary>Содержание</summary>${contents}</details>
${body}
<footer><a href="#contents">К содержанию</a>${key === "privacy" ? '<a href="/terms">Пользовательское соглашение</a>' : '<a href="/policy">Политика конфиденциальности</a>'}</footer>
</main></body></html>`;
}
const pages = { "/policy": render("privacy"), "/terms": render("agreement") };
module.exports = path => pages[path];
