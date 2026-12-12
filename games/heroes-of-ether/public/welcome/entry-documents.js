/* Один просмотрщик для сайта и первого знакомства с Эффи. */
(function () {
  "use strict";
  const { documents, versions } = window.KillexDocuments;
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }
  function openDocument(key, consent) {
    const doc = documents[key];
    const modal = element("dialog");
    modal.className = "entry-document";
    modal.setAttribute("aria-labelledby", "entry-document-title");
    const heading = element("h2", doc.title);
    heading.id = "entry-document-title";
    const close = element("button", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Закрыть");
    close.onclick = () => modal.close();
    const header = element("header");
    header.append(heading, close);
    const content = element("article");
    content.tabIndex = 0;
    content.autofocus = true;
    const contents = versions[key] ? element("details") : null;
    if (contents) {
      const edition = [doc.date, "Редакция " + versions[key]].filter(Boolean).join(" · ");
      contents.append(element("summary", "Содержание"));
      content.append(element("small", edition), contents);
    }
    for (const [title, text] of doc.sections) {
      const section = element("h3", title);
      if (contents) {
        section.tabIndex = -1;
        const jump = element("button", title);
        jump.type = "button";
        jump.onclick = () => {
          contents.open = false;
          section.focus({ preventScroll: true });
          content.scrollTop += section.getBoundingClientRect().top - content.getBoundingClientRect().top - 12;
        };
        contents.append(jump);
      }
      content.append(section);
      for (const clause of text.split("\n\n")) content.append(element("p", clause));
    }
    modal.append(header, content);
    if (consent) {
      const label = element("label");
      const box = element("input");
      box.type = "checkbox";
      box.checked = consent.checked;
      box.onchange = () => consent.onChange(box.checked);
      label.append(box, key === "privacy"
        ? "Я ознакомился с политикой конфиденциальности"
        : "Я принимаю условия пользовательского соглашения");
      const done = element("button", "Готово");
      done.type = "button";
      done.onclick = () => modal.close();
      const footer = element("footer");
      footer.append(label, done);
      modal.append(footer);
    }
    modal.addEventListener("close", () => modal.remove(), { once: true });
    document.body.append(modal);
    modal.showModal();
    return modal;
  }
  function createChecklist(refresh) {
    const list = element("div");
    list.className = "entry-checklist";
    list.hidden = true;
    list.append(element("p", "Открой оба документа и поставь отметку в каждом"));
    const rows = Object.keys(versions).map((key) => {
      const row = element("button", documents[key].title);
      row.type = "button";
      row.setAttribute("aria-haspopup", "dialog");
      const checked = () => row.getAttribute("aria-pressed") === "true";
      const mark = (value) => row.setAttribute("aria-pressed", String(value));
      mark(false);
      row.onclick = () => openDocument(key, {
        checked: checked(),
        onChange(value) {
          mark(value);
          refresh();
        },
      });
      list.append(row);
      return { checked, mark };
    });
    let profileId;
    return {
      list,
      show(id) {
        if (profileId !== id) rows.forEach((row) => row.mark(false));
        profileId = id;
        list.hidden = !id;
      },
      complete: () => rows.every((row) => row.checked()),
    };
  }
  Object.assign(window.KillexDocuments, { openDocument, createChecklist });
})();
