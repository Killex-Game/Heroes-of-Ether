"use strict";
(() => {
  const serverCharts = [
    ["online", "Общий онлайн", "игроков", "Наибольшее число участников по данным игры"],
    ["tick", "Время игрового такта", "мс", "Наибольшее из минутных значений p95 за интервал"],
    ["gap", "Интервал игровых тактов", "мс", "Наибольшее из минутных значений p95 за интервал"],
    ["loop", "Задержка цикла Node.js", "мс", "Наибольшее значение p99 за интервал"],
    ["network", "Исходящий трафик VPS", "Мбит/с", "Средняя скорость внешнего интерфейса"],
    ["cpu", "Процессор игры", "%", "100% соответствуют одному логическому ядру"],
    ["memory", "Память игры", "МиБ", "Пиковый объём резидентной памяти процесса"],
    ["gc", "Паузы сборщика мусора", "мс", "p95 времени сборки мусора в процессе игры"],
    ["queue", "Очередь бустеров", "действий", "Наибольшее число ожидающих действий"],
    ["saving", "Ожидают сохранения", "МиБ", "Пиковый объём данных в очереди записи"],
    ["database", "Давность проверки базы", "с", "Время с последней подтверждённой проверки PostgreSQL"],
  ];
  const roomCharts = [
    ["players","Игроки","игроков","Пиковое число участников"], ["rooms","Комнаты","комнат","Открытые комнаты"],
    ["parts","Части игроков","частей","Пиковое число частей"], ["projectiles","Снаряды","снарядов","Одновременно на поле"],
    ["written","Исходящий поток комнаты","Мбит/с","Байты, записанные в соединения этого вида арен"],
    ["buffered","Буфер отправки","КиБ","Байты, ожидающие отправки из соединений"],
    ["deliveries","Рассылка чата","отправок/мин","Сколько сообщений сервер отправил по соединениям получателей"],
  ];
  const actionNames = {split:"Деления",feed:"Выбросы массы",booster:"Применения бустеров",chat:"Сообщения чата",
    join:"Входы в бой",gift:"Подарки",treasury:"Взносы в казну",reward:"Выдачи боевых наград"};
  const timings = {state:"Интервал сетевых кадров",raf:"Интервал отрисовки",first:"Вход до первого кадра",
    reconnect:"Переподключение до кадра",chat:"Обработка сообщения",gift:"Отправка подарка",treasury:"Запись взноса",reward:"Начисление награды"};
  function chartsFor(view) {
    if (view === "server") return serverCharts;
    const lobby = view === "lobby";
    const actions = lobby ? ["chat","gift","treasury"] : ["split","feed","booster","chat","join"];
    const durations = lobby ? ["chat","gift","treasury"] : ["state","raf","first","reconnect","chat"];
    if (view === "joker" || view === "winter") { actions.push("reward"); durations.push("reward"); }
    return [
      ...(lobby ? [] : roomCharts),
      ...actions.map(key => [key,actionNames[key],"/мин","Среднее число действий в минуту"]),
      ...durations.map(key => [key+"Ms",timings[key],"мс",["state","raf","first","reconnect"].includes(key)
        ? "p95 по выборке игроков с активной вкладкой" : "p95 времени серверной операции"]),
    ];
  }
  const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
  const alarms = { exporter:"нет связи с источником", stale:"устарел игровой замер", tick:"такты дольше 50 мс",
    bandwidth:"канал близок к пределу", database:"проблема с сохранением в PostgreSQL" };
  const element = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const shape = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  function time(seconds, includeDay) {
    return new Date(seconds * 1000).toLocaleString("ru-RU", {
      ...(includeDay ? { month:"2-digit", day:"2-digit" } : {}), hour:"2-digit", minute:"2-digit",
    });
  }
  function draw(spec, data) {
    const [key, title, unit, caption] = spec, points = data.series[key] || [];
    const card = element("article", undefined, "monitor-chart");
    card.append(element("h3", title));
    const maximum = Math.max(...points.map(point => point[1])), last = points.at(-1);
    const reading = element("strong", number.format(last[1]) + " " + unit, "metric-history-reading");
    card.append(reading, element("small", "Последняя точка " + time(last[0], true) + " / максимум " + number.format(maximum) + " " + unit));
    const plot = shape("svg", { viewBox:"0 0 440 90", role:"img", "aria-label":title + ", максимум " + number.format(maximum) + " " + unit });
    for (const y of [8,43,80]) plot.append(shape("line", {x1:4,x2:436,y1:y,y2:y,class:"monitor-grid"}));
    let path = "", previous, x, y, runLength = 0;
    for (const [at, value] of points) {
      const connected = previous !== undefined && at - previous <= data.step * 1.5;
      if (!connected && runLength === 1)
        plot.append(shape("circle", {cx:x,cy:y,r:2,class:"metric-history-point"}));
      runLength = connected ? runLength + 1 : 1;
      x = 4 + 432 * (at - data.start) / (data.end - data.start);
      y = 80 - 72 * value / (maximum || 1);
      path += (connected ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
      previous = at;
    }
    plot.append(shape("path", {d:path,class:"metric-history-line"}), shape("circle", {cx:x,cy:y,r:3,class:"metric-history-point"}));
    const axis = element("div", undefined, "metric-history-axis"), day = data.end - data.start >= 86400;
    axis.append(element("span",time(data.start,day)),element("span",time(data.end,day)));
    card.append(plot, axis, element("p", caption));
    return card;
  }
  class PerformanceHistory {
    constructor(api) {
      this.api = api;
      this.root = document.getElementById("metricHistory");
      this.status = document.getElementById("metricHistoryStatus");
      this.graphs = document.getElementById("metricHistoryGraphs");
      this.range = document.getElementById("metricHistoryRange");
      this.group = document.getElementById("metricHistoryView");
      this.group.onchange = this.range.onchange = () => { this.graphs.replaceChildren(); this.restart(); };
      document.addEventListener("visibilitychange", () => this.restart());
    }
    view(visible) {
      if (!visible) return this.lock();
      this.root.hidden = false;
      this.restart();
    }
    lock() {
      this.root.hidden = true;
      this.run = null;
      clearTimeout(this.timer);
      this.graphs.replaceChildren();
      this.status.textContent = "";
    }
    restart() {
      clearTimeout(this.timer);
      this.run = null;
      if (document.hidden || this.root.hidden) return;
      const run = this.run = Symbol();
      if (!this.graphs.childElementCount) this.status.textContent = "Загружаем историю…";
      this.load(run);
    }
    async load(run) {
      try {
        const data = await this.api("metrics-history?range=" + this.range.value + "&view=" + this.group.value);
        if (this.run !== run) return;
        const { checked, sampleAt, scraping, game } = data.status, at = data.at / 1000;
        const scrapingNow = scraping === 1 && Math.abs(at - checked) < 60;
        const current = scrapingNow && game === 1 && Math.abs(at - sampleAt) < 60;
        this.status.dataset.health = current ? "normal" : "warning";
        const update = current ? "Сбор работает" : scrapingNow ? "Нет свежего игрового замера" : "Сборщик не получает метрики игры";
        this.status.textContent = update + (sampleAt > 0 ? ". Последний игровой замер " + time(sampleAt, true) : ".");
        const active = data.alarms.map(name => alarms[name]).filter(Boolean);
        if (active.length) {
          this.status.dataset.health = "critical";
          this.status.textContent += ". Активные предупреждения: " + active.join(", ");
        }
        const specs = chartsFor(this.group.value);
        const available = specs.filter(([key]) => data.series[key]?.length);
        const missing = specs.filter(([key]) => !data.series[key]?.length);
        const nodes = available.map(spec => draw(spec,data));
        if (!available.length) nodes.push(element("p","За выбранный период измерений нет.","muted"));
        else if (missing.length) {
          const fold = element("details",undefined,"history-missing");
          fold.open = this.graphs.querySelector("details")?.open || false;
          fold.append(element("summary","Без измерений (" + missing.length + ")"),
            element("p",missing.map(item => item[1]).join(", "),"muted"));
          nodes.push(fold);
        }
        this.graphs.replaceChildren(...nodes);
      } catch (error) {
        if (this.run !== run) return;
        this.status.dataset.health = "warning";
        this.status.textContent = error.message || "Нет связи с хранилищем метрик.";
      } finally {
        if (this.run === run)
          this.timer = setTimeout(() => this.load(run), this.range.value === "1h" ? 15000 : 60000);
      }
    }
  }
  window.KillexPerformanceHistory = PerformanceHistory;
})();
