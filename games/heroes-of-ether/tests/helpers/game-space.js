"use strict";
const assert = require("node:assert/strict");

// Use trusted keyboard events so the browser runs its native button activation.
module.exports = async function checkGameSpace(page, scope) {
  const form = scope.locator("#spaceGuardFixture");
  await scope.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "spaceGuardFixture";
    dialog.innerHTML = '<button type="button">Получить</button><input type="text"><input type="checkbox">';
    dialog.querySelector("button").onclick = () => dialog.close();
    document.body.append(dialog);
    dialog.showModal();
  });
  try {
    const button = form.getByRole("button"), input = form.getByRole("textbox"), check = form.getByRole("checkbox");
    await button.focus();
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert(await form.isVisible(), "Holding or releasing Space cannot confirm a dialog");
    await input.fill("Два");
    await input.press("End");
    await input.press("Space");
    await input.pressSequentially("слова");
    assert.equal(await input.inputValue(), "Два слова");
    await check.press("Space");
    assert(await check.isChecked());
    await button.focus();
    await page.keyboard.down("Space");
    await input.focus();
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert.equal(await input.inputValue(), "Два слова", "Holding a blocked key cannot insert text after focus moves");
    await button.press("Enter");
    assert(await form.isHidden());
    await form.evaluate(el => el.showModal());
    await button.focus();
    await page.keyboard.down("Space");
    await button.click();
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert(await form.isHidden());
    await form.evaluate(el => {
      const menu = document.createElement("div"), outside = document.createElement("span");
      if (menu.showPopover) menu.setAttribute("popover", "manual");
      else menu.setAttribute("role", "dialog");
      menu.append(document.createElement("button"));
      outside.tabIndex = 0;
      outside.addEventListener("keydown", () => { el.dataset.leaked = "yes"; });
      el.after(menu,outside);
      if (menu.showPopover) menu.showPopover();
      outside.focus();
    });
    await page.keyboard.press("Space");
    assert.equal(await form.getAttribute("data-leaked"), null, "Space cannot reach the arena behind a popover");
    await form.evaluate(el => {el.nextElementSibling.remove(); el.nextElementSibling.remove();});
  } finally {
    await form.evaluate(el => el.remove());
  }
};
