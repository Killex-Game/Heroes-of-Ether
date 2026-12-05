"use strict";
(() => {
  const format = new Intl.NumberFormat("ru-RU");
  const icons = {
    greatness:["Величие",window.KillexGreatnessUI.SOURCE],
    bucks:["Эфир","assets/currencies/ether/icon-128.webp"],
    tickets:["Билеты рулетки","assets/roulette/ticket-v2.webp?art=20261123-interface-art"],
    coins:["Монеты","assets/currencies/coins/icon-128.webp"],
    crystals:["Кристаллы","assets/currencies/crystals/icon-128.webp"],
  };
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function value(key, count) {
    const [label,src] = icons[key], item = element("span","event-reward-amount");
    const icon = new Image(18,18);
    icon.src = src; icon.alt = label;
    item.title = label;
    item.append(document.createTextNode(format.format(count)),icon);
    return item;
  }
  function rewards(prize) {
    const list = element("span","event-ranking-reward");
    for (const key of Object.keys(icons)) if (prize[key]) list.append(value(key,prize[key]));
    return list;
  }
  function placePrizes(list, prizes) {
    if (!prizes) return;
    const signature = JSON.stringify(prizes);
    if (list.dataset.schedule === signature) return;
    list.replaceChildren(...prizes.map(prize => {
      const card = element("div","event-ranking-prize");
      card.append(element("strong","event-prize-place",prize.from + "-" + prize.to + " места"),rewards(prize));
      return card;
    }));
    list.dataset.schedule = signature;
  }
  function playerRow(player, {mine,avatar,open,tag="div"}) {
    const row = element(open ? "button" : tag,"clan-ranking-player leaderboard-row");
    row.dataset.place = player.rank;
    row.dataset.playerId = player.id;
    if (open) { row.type = "button"; row.onclick = () => open(player.id); }
    row.classList.toggle("clan-ranking-self",player.id === mine);
    const label = player.level ? window.KillexIdentity.label(player) : player.name;
    const name = element("span","clan-rank-name",label);
    name.classList.toggle("name-premium",!!player.account?.premium);
    name.classList.toggle("name-vip",!!player.account?.vip);
    row.append(element("span","clan-rank",player.rank));
    if (avatar) row.append(avatar(player));
    row.append(name,element("strong","ranking-score",format.format(player.score)));
    return row;
  }
  window.KillexEventStandings = {icons,value,rewards,placePrizes,playerRow};
})();
