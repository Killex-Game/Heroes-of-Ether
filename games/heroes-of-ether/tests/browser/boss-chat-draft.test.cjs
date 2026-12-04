"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, firefox, webkit } = require("playwright");
const publicDir = path.resolve(__dirname, "../../public");

async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 640 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent('<main id="arena"></main>');
    for (const file of ["styles/components/player-chat.css", "ui/events/joker-and-magician/joker.css"])
      await page.addStyleTag({ path: path.join(publicDir, file) });
    for (const file of ["shared/request-identifiers.js", "shared/chat-links.js", "shared/control-state.js", "ui/chat/player-chat.js"])
      await page.addScriptTag({ path: path.join(publicDir, file) });
    await page.evaluate(() => {
      window.sent = [];
      window.chat = new KillexChat.ArenaChat(packet => { window.sent.push(packet); return true; }, undefined, { keepBattleDraft: true });
      chat.start("first");
      chat.connect();
    });
    const button = page.locator(".arena-chat-toggle"), input = page.getByRole("textbox");
    const normal = "Чат арены", draft = "Черновик сообщения";
    async function expectLabel(label) {
      assert.equal(await button.getAttribute("aria-expanded"), "false");
      assert.equal(await button.textContent(), label);
    }
    async function send(text) {
      await button.click();
      await input.fill(text);
      await page.getByRole("button", { name: "Отправить сообщение" }).click();
      return page.evaluate(() => window.sent.at(-1));
    }
    async function next(owner = "first") {
      await page.evaluate(id => {
        chat.disconnect();
        chat.expand(false);
        chat.start(id);
        chat.connect();
      }, owner);
    }
    function ack(packet, text, author = "first") {
      return { type: "chatResult", ok: true, requestId: packet.requestId,
        message: { id: packet.requestId, text, at: 1, author: { id: author, name: "Игрок" } } };
    }
    const original = "  Встретимся  у ёлки!  ";
    const old = await send(original);
    await next();
    await expectLabel(draft);
    const size = await page.locator(".arena-chat-label").boundingBox();
    assert(size.width > 40 && size.height > 8, "Draft text is visible on the actual mobile button");
    await button.click();
    assert.equal(await input.inputValue(), original);
    assert.equal(await page.evaluate(() => window.sent.length), 1);
    await input.fill("Новый текст");
    await page.evaluate(packet => chat.confirmDraft(packet, "first"), ack(old, original));
    assert.equal(await input.inputValue(), "Новый текст");
    await button.click();
    await expectLabel(normal);

    const accepted = await send("Атакуем!");
    await page.evaluate(packet => chat.receive(packet), ack(accepted, "Атакуем!"));
    await next();
    await expectLabel(normal);
    await button.click();
    assert.equal(await input.inputValue(), "");
    await button.click();

    const delayed = await send(original);
    await next();
    await expectLabel(draft);
    await page.evaluate(packet => chat.confirmDraft(packet, "unrelated-profile"), ack(delayed, original));
    await expectLabel(draft);
    await page.evaluate(packet => chat.receive(packet), ack(delayed, original));
    await expectLabel(normal);
    await button.click();
    assert.equal(await input.inputValue(), "");
    await button.click();

    await send(original);
    await next();
    await button.click();
    await input.fill("");
    await button.click();
    await expectLabel(normal);
    const privateText = await send(original);
    await next("second");
    await expectLabel(normal);
    await button.click();
    assert.equal(await input.inputValue(), "");
    await input.fill("От другого игрока");
    await page.evaluate(packet => chat.confirmDraft(packet, "first"), ack(privateText, original));
    assert.equal(await input.inputValue(), "От другого игрока");
    await button.click();
    const prior = await send(original);
    await next("second");
    const current = await send("Только во второй комнате");
    assert.notEqual(current.requestId, prior.requestId);
    await page.evaluate(packet => chat.confirmDraft(packet, "second"), ack(prior, original, "second"));
    assert.equal(await input.inputValue(), "Только во второй комнате");
    await page.evaluate(packet => chat.receive(packet), ack(current, current.text, "second"));
    await button.click();
    await expectLabel(normal);
    assert.equal(await page.locator(".chat-message").count(), 1);
    assert.equal(await page.locator(".chat-text").textContent(), "Только во второй комнате");
    const refused = await send("Попытка отправки");
    await page.evaluate(id => chat.receive({ type: "chatResult", requestId: id, ok: false, error: "Бой завершён." }), refused.requestId);
    await next("second");
    await expectLabel(normal);
    await page.clock.install();
    const overdue = await send("Черновик после ожидания");
    await page.clock.fastForward(8001);
    await next("second");
    await expectLabel(draft);
    await page.evaluate(packet => chat.confirmDraft(packet, "second"), ack(overdue, overdue.text, "second"));
    await expectLabel(normal);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await ({ chromium, firefox, webkit }[engine]).launch({
    ...(engine === "chromium" && process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
  });
  try { for (const width of [1100, 390]) await check(browser, width); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
