/* Permanent ether exchange is independent of the brewing event. */
"use strict";
(() => {
  const R = window.KillexAlchemyRules;
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls || ""; if (text !== undefined) n.textContent = text; return n; };
  const button = (text, action, cls = "sf-button") => { const n = el("button", cls, text); n.type = "button"; n.onclick = action; return n; };
  class EtherGenerator {
    constructor(owner) {
      this.owner = owner; this.busy = false; this.visit = 0;
      this.trigger = button("", () => this.open(), "menu-tile sf-button sf-secondary alchemy-permanent"); this.trigger.id = "etherGeneratorButton";
      const icon = el("img", "menu-icon"); icon.src = "assets/menu-icons/avatar-style-v1/128/generator.webp?art=20261123-interface-art"; icon.alt = ""; this.trigger.append(icon, el("strong", "", "Эфирный генератор"));
      document.getElementById("promoCodeSection").before(this.trigger);
      this.trigger.setAttribute("aria-haspopup", "dialog"); this.trigger.setAttribute("aria-controls", "etherGeneratorDialog");
      this.dialog = el("dialog", "alchemy-lab ether-generator-dialog"); this.dialog.id = "etherGeneratorDialog"; this.dialog.setAttribute("aria-labelledby", "etherGeneratorTitle");
      const head = el("header", "alchemy-heading"), title = el("h1", "", "Эфирный генератор"); title.id = "etherGeneratorTitle";
      const close = button("×", () => this.dialog.close(), "booster-close"); close.setAttribute("aria-label", "Вернуться в лобби"); head.append(title, close);
      const main = el("main", "ether-generator-body");
      const art = document.createElementNS("http://www.w3.org/2000/svg","svg");
      art.classList.add("ether-generator-art");
      art.setAttribute("viewBox","0 0 900 600");
      art.setAttribute("aria-hidden","true");
      // The blue channel isolates the orb behind the stationary gold bands.
      art.innerHTML = `<defs>
        <filter id="generatorBlue" color-interpolation-filters="sRGB"><feColorMatrix type="matrix"
          values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  -3 0 3 0 0"/></filter>
        <mask id="generatorOrbMask" maskUnits="userSpaceOnUse" x="350" y="74" width="276" height="330">
          <image href="${R.asset("generator")}" width="900" height="600" filter="url(#generatorBlue)"/>
        </mask></defs>
        <image href="${R.asset("generator")}" width="900" height="600"/>
        <g mask="url(#generatorOrbMask)"><g transform="translate(484 238) scale(.85 1)">
          <g class="generator-moving-orb"><image href="${R.asset("generator-orb-v2")}" x="-164" y="-165" width="346" height="346"/></g>
        </g></g>`;
      const gauge = el("section", "alchemy-gauge"); this.amount = el("strong", "alchemy-natural"); this.bar = el("progress"); this.bar.max = R.NATURAL_PER_EXCHANGE; this.bar.setAttribute("aria-label", "Природный эфир");
      this.exchange = button("Создать 10 ", () => this.convert()); this.exchange.id = "alchemyExchange";
      const currency = el("img", "ether-generator-currency"); currency.src = "assets/menu-icons/128/currency_bucks.webp"; currency.alt = "эфира"; currency.width = currency.height = 24; this.exchange.append(currency);
      gauge.append(el("span", "", "Природный эфир"), this.amount, this.bar, this.exchange); main.append(art, gauge);
      this.dialog.append(head, main); document.body.append(this.dialog);
      this.dialog.addEventListener("close", () => { this.visit++; this.trigger.focus({preventScroll:true}); });
      document.addEventListener("killex:profile", () => this.sync());
      new MutationObserver(() => { if (!owner.isLobby()) this.dialog.close(); }).observe(document.body, {attributes:true, attributeFilter:["data-screen"]});
    }
    open() {
      if (!this.owner.isLobby()) return;
      this.visit++; window.KillexWindows.open(this.dialog); this.sync(); this.owner.loadProfile();
    }
    sync() {
      if (!this.dialog.open) return;
      const natural = this.owner.getProfile()?.alchemy?.natural || 0;
      this.amount.textContent = natural.toLocaleString("ru-RU") + " / " + R.NATURAL_PER_EXCHANGE.toLocaleString("ru-RU");
      this.bar.value = Math.min(natural, R.NATURAL_PER_EXCHANGE); this.exchange.disabled = this.busy || (natural < R.NATURAL_PER_EXCHANGE && !this.requestId);
    }
    async convert() {
      if (this.busy || !this.owner.isLobby()) return;
      const profileId = this.owner.getProfile()?.id;
      if (this.requestProfile !== profileId) { this.requestId = null; this.requestProfile = profileId; }
      this.requestId ||= window.KillexRequestIds.create(); this.busy = true; this.sync(); const visit = this.visit;
      try {
        const response = await fetch("/api/alchemy/action", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"exchange",requestId:this.requestId}),signal:AbortSignal.timeout(12000)});
        const data = await response.json();
        if (!response.ok) { if (response.status < 500) this.requestId = null; throw Error(data.error || "Обмен сейчас недоступен."); }
        this.requestId = null;
        if (this.owner.getProfile()?.id !== profileId) return;
        this.owner.updateProfile(data.profile);
        if (this.dialog.open && visit === this.visit) window.KillexWindows.notice(this.dialog,"Эфир создан","Получено 10 эфира",this.exchange.querySelector("img").src);
      } catch (error) {
        if (this.dialog.open && visit === this.visit) window.KillexWindows.notice(this.dialog,"Обмен не завершён",error.name === "TimeoutError" || error instanceof TypeError ? "Ответ задерживается. Повтори обмен: повторного списания не будет." : error.message);
      } finally { this.busy = false; this.sync(); }
    }
  }
  window.KillexEtherGenerator = EtherGenerator;
})();
