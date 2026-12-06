/* Баннеры VIP/Premium, события и кнопка статусов. */
"use strict";
(() => {
  const product = document.querySelector(".promo-products"),
    events = document.querySelector(".promo-events");
  const label = (node, eyebrow, title, description) => {
    const small = document.createElement("span"),
      heading = document.createElement("h2"),
      copy = document.createElement("p");
    small.className = "promo-eyebrow";
    small.textContent = eyebrow;
    heading.textContent = title;
    copy.textContent = description;
    node.replaceChildren(small, heading, copy);
  };
  const permanent = [
    {id:"vip", name:"VIP", image:"assets/accounts/vip-banner.png", caption:"Золотое сияние и больше наград"},
    {id:"premium", name:"Premium", image:"assets/accounts/premium-banner.webp", caption:"Аметистовое сияние и особые привилегии"},
  ];
  function makeSlide({id, name, image, caption, icon, rewards}) {
    const slide = document.createElement("div"),
      copy = document.createElement("div");
    slide.className = "promo-slide";
    slide.dataset.tier = id;
    slide.classList.toggle("promo-merchant", image === "assets/shop/promotions/merchant-banner.webp");
    slide.style.backgroundImage = 'url("'+image+'")';
    copy.className = "promo-slide-copy";
    label(copy, "Игровые продукты", name, caption);
    const pedestal = document.createElement("div");
    pedestal.className = "promo-pedestal";
    if (rewards?.length) {
      const display = document.createElement("div");
      display.className = "promo-reward-display";
      slide.classList.add("promo-event-product");
      for (const reward of rewards.slice(0, 3)) {
        const item = document.createElement("span"), image = new Image(), count = document.createElement("small");
        image.src = reward.icon;
        image.alt = reward.name;
        count.textContent = "×" + reward.amount.toLocaleString("ru-RU");
        item.append(image, count);
        display.append(item);
      }
      pedestal.append(display);
    } else if (icon) {
      const emblem = new Image();
      emblem.className = "promo-product-emblem";
      emblem.alt = "";
      emblem.src = icon;
      slide.classList.add("promo-event-product");
      pedestal.append(emblem);
    }
    if (pedestal.childElementCount) {
      if (slide.classList.contains("promo-merchant")) {
        const scene = document.createElement("div");
        scene.className = "promo-merchant-scene";
        scene.append(pedestal);
        slide.append(scene);
      } else slide.append(...pedestal.children);
    }
    slide.append(copy);
    return slide;
  }
  const now = () => window.KillexAppearance?.now?.() ?? Date.now();
  let profile, key, entries, current, started, cancelTimer, deadline = Infinity, period;
  function render() {
    const at = now(), offers = window.KillexVirtualProducts.eventBannerProducts(profile, at);
    const promos = (profile?.promotions || []).filter(id => profile.promotionEndsAt?.[id] > at)
      .map(id => window.KillexVirtualProducts.get(id, profile)).filter(p => p?.type === "promotion");
    const newKey = JSON.stringify([profile?.firstStatusDays, offers.map(({product}) => product.id), promos.map(p => [p.id,p.name,window.KillexVirtualProducts.priceQuote(p,profile).label,p.icon,p.rewards])]);
    const newDeadline = Math.min(...offers.map(offer => offer.endsAt), ...promos.map(p => profile.promotionEndsAt[p.id]));
    const changed = key !== newKey;
    if (changed) {
      key = newKey; started = at;
      period = offers.length || promos.length ? 12000 : 120000;
      entries = promos.map(p => ({id:p.id, name:p.name, promo:true, caption:"Акция за " + window.KillexVirtualProducts.priceQuote(p,profile).label,
        image:"assets/shop/promotions/merchant-banner.webp", icon:p.icon, rewards:p.rewards})).concat(offers.map(({product: p}) => ({...p.eventBanner, id:p.id, name:p.name, icon:p.icon})), permanent.map(item => {
        const days = profile?.firstStatusDays?.[item.id];
        return days ? {...item, caption:"Первая активация на " + days + " дня бесплатно"} : item;
      }));
      product.replaceChildren(...entries.map(makeSlide));
      current = null;
    }
    if (changed || deadline !== newDeadline) {
      deadline = newDeadline;
      cancelTimer?.();
      cancelTimer = window.KillexActivity.every(render,
        () => Math.min(period - (Math.max(0, now()-started) % period), deadline-now()),
        () => document.body.dataset.screen === "lobby");
    }
    const item = entries[Math.floor(Math.max(0, at-started) / period) % entries.length];
    if (current === item) return;
    current = item;
    product.dataset.tier = item.id;
    product.setAttribute("aria-label", "Открыть " + item.name);
    for (const slide of product.children) {
      const active = slide.dataset.tier === item.id;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", String(!active));
    }
  }
  render();
  document.addEventListener("killex:profile", e => { profile = e.detail; render(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && document.body.dataset.screen !== "arena") render();
  });
  product.tabIndex = 0;
  product.setAttribute("role", "button");
  product.onclick = () => {
    if (now() >= deadline) { render(); return; }
    if (current.promo) document.dispatchEvent(new CustomEvent("killex:show-promotion", {detail:current.id}));
    else if (current.action) document.dispatchEvent(new Event(current.action));
    else document.dispatchEvent(new CustomEvent("killex:open-status", {detail:current.id}));
  };
  product.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      product.click();
    }
  };
  events.style.backgroundImage = 'url("assets/characters/pets/shop-banner.webp?art=20261124-lobby-pets")';
  label(events, "Предложения", "Питомцы", "Выбери верного друга для арены");
  const offers = document.querySelector(".promo-offers");
  if (offers) {
    offers.tabIndex = 0;
    offers.setAttribute("role", "button");
    offers.onclick = () => document.dispatchEvent(new Event("killex:open-featured-event"));
    offers.onkeydown = (e) => {
      if (["Enter", " "].includes(e.key)) {
        e.preventDefault();
        offers.click();
      }
    };
    document.addEventListener("killex:profile", ({ detail: profile }) => {
      const event = profile.event || profile.scheduledEvent;
      const banner = event && window.KillexNewsLayout.eventImage(
        event.contentPack === "core-v1" ? "lucky-week-v1" : event.contentPack, !profile.event,
      );
      offers.classList.toggle("has-event-banner", !!banner);
      offers.style.backgroundImage = banner ? 'url("' + banner + '")' : "none";
      label(
        offers,
        "События",
        event?.name || event?.title || "События",
        event
          ? profile.event
            ? "Событие проходит сейчас"
            : "Начало " +
              new Date(event.startsAt).toLocaleString("ru-RU", {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })
          : "Следующее событие скоро появится здесь",
      );
    });
  }
  const account = document.getElementById("accountButton"),
    icons = document.createElement("span");
  // A preview opened before the layout update can still serve the previous lobby markup.
  const actions = account.parentElement;
  if (!actions.closest(".lobby-shortcuts")) {
    const events = actions.nextElementSibling;
    if (events?.classList.contains("lobby-event-actions")) {
      const shortcuts = document.createElement("div");
      shortcuts.className = "lobby-shortcuts";
      actions.before(shortcuts);
      shortcuts.append(actions, events);
    }
  }
  const offer = document.getElementById("promotionsButton");
  if (!offer.querySelector(".promotion-button-title")) {
    const caption = document.createElement("span");
    caption.className = "promotion-button-title";
    offer.prepend(caption);
    caption.append(offer.querySelector("img"), offer.querySelector("strong"));
  }
  icons.className = "account-button-icons";
  for (const tier of ["vip", "premium"]) {
    const img = new Image();
    img.src = "assets/accounts/" + tier + ".png";
    img.alt = tier === "vip" ? "VIP" : "Premium";
    const box = document.createElement("span");
    box.className = "status-icon " + tier;
    box.append(img);
    icons.append(box);
  }
  const accountLabel = document.createElement("span");
  accountLabel.textContent = "Статусы";
  account.replaceChildren(icons, accountLabel);
  account.setAttribute("aria-label", "Статусы: VIP и Premium");
})();
