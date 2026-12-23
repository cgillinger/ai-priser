"use strict";

const $ = (selector) => document.querySelector(selector);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children.filter((child) => child !== null && child !== ""));
  return node;
};
/* Texten med appnamnet som länk, när måttet har en adress. */
const link = (url, text, title) => el("a", title ? { href: url, rel: "noopener", title } : { href: url, rel: "noopener" }, text);
const linked = (text, measure) => {
  const at = measure.app_url ? text.indexOf(measure.app) : -1;
  return at < 0 ? [text] : [text.slice(0, at), link(measure.app_url, measure.app), text.slice(at + measure.app.length)];
};
const number = (digits) => new Intl.NumberFormat("sv-SE", { maximumSignificantDigits: digits });
const two = number(2);
const three = number(3);
const day = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("sv-SE", { day: "numeric", month: "long", year: "numeric" });
const short = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("sv-SE", { day: "numeric", month: "numeric" });

let data, measures, previous, monthAgo;
const state = { key: "", dir: 1 };

/* Kostnad i kronor, eller en förklaring när modellen inte klarar måttet. */
function cost(model, measure) {
  if (measure.image && !model.image) return { why: "Modellen tar inte emot bilder." };
  if (measure.min_context && model.context_length < measure.min_context) {
    return { why: `Kontextfönstret är för litet (${two.format(model.context_length)} tokens).` };
  }
  // En enda stor fråga kan hamna i en dyrare pristrappa.
  let price = model.price;
  if (measure.single_request) {
    for (const tier of model.tiers || []) if (measure.in > tier.above) price = tier.price;
  }
  return { kr: (measure.in * price[0] + measure.out * price[1]) / 1e6 * data.fx.usd_sek };
}

function sortValue(model, key) {
  if (key === "model") return `${model.provider_name} ${model.name}`;
  if (key === "usd_in") return model.price[0];
  if (key === "usd_out") return model.price[1];
  const result = cost(model, measures.find((m) => m.id === key));
  return result.kr ?? null;
}

function compare(a, b) {
  const x = sortValue(a, state.key), y = sortValue(b, state.key);
  if (x === null || y === null) return (x === null) - (y === null); // tomma rutor alltid sist
  return state.dir * (typeof x === "string" ? x.localeCompare(y, "sv") : x - y);
}

function changes(model) {
  const lines = [];
  for (const [entry, label] of [[previous, "Sedan"], [monthAgo, "30 dagar, från"]]) {
    const old = entry && entry.models[model.id];
    if (!old) continue;
    const parts = [];
    ["in", "ut"].forEach((name, i) => {
      const percent = (model.price[i] / old[i] - 1) * 100;
      if (!Number.isFinite(percent) || Math.abs(percent) < 0.5) return;
      parts.push(el("span", { class: percent > 0 ? "up" : "down" }, ` ${name} ${percent > 0 ? "↑" : "↓"} ${two.format(Math.abs(percent))} %`));
    });
    if (parts.length) lines.push(el("div", {}, `${label} ${short(entry.date)}:`, ...parts));
  }
  return lines;
}

// Markering för modeller som går att köra på en egen speldator, per datorfall.
function localNote(model) {
  if (!model.local) return null;
  const names = (verdict) => (data.local_cases || [])
    .filter((c) => model.local.cases[c.id] === verdict).map((c) => `${c.vram_gb} GB`).join(" och ");
  const good = names("bra");
  const slow = names("langsamt");
  const text = [good ? `med ${good} grafikminne` : "", slow ? `långsamt med ${slow}` : ""].filter(Boolean).join(", ");
  const title = `Öppna vikter, ungefär ${model.local.size_gb} GB nedkomprimerad. Bedömning efter tumregel, se metodnoten.`;
  return el("div", { class: "local", title }, `Går att köra hemma: ${text}`);
}

function row(model, maxima) {
  const isNew = previous && !previous.models[model.id];
  const className = data.classes.find((c) => c.id === model.class).name;
  const tr = el("tr", {}, el("td", { class: "model" },
    el("strong", {}, model.name),
    el("div", { class: "meta" },
      el("span", {}, model.pricing_url ? link(model.pricing_url, model.provider_name, `${model.provider_name}s egen prissida`) : model.provider_name),
      el("span", {}, className),
      model.mine ? el("span", { class: "mine" }, model.mine.url ? link(model.mine.url, `${model.mine.label} ↗`) : model.mine.label) : null,
      isNew ? el("span", { class: "new" }, "Ny") : null),
    localNote(model)));

  measures.forEach((measure) => {
    const td = el("td", { "data-label": measure.short, class: measure.start ? "groupstart" : "" });
    const result = cost(model, measure);
    if (result.why) {
      const button = el("button", { type: "button", class: "na", title: result.why, "aria-label": result.why }, "–");
      const why = el("span", { class: "why", hidden: "" }, result.why);
      button.addEventListener("click", () => { why.hidden = !why.hidden; });
      td.append(button, why);
    } else {
      const perKrona = measure.unit === "per_krona";
      const bar = el("span", { class: "bar", "aria-hidden": "true" });
      bar.style.width = `${result.kr / maxima[measure.id] * 5}rem`;
      td.append(
        el("span", { class: "value" }, two.format(perKrona ? 1 / result.kr : result.kr),
          el("span", { class: "unit" }, perKrona ? " st" : " kr")),
        bar);
    }
    tr.append(td);
  });

  const usd = el("div", { class: "usd" }, el("div", {}, `${three.format(model.price[0])} / ${three.format(model.price[1])}`));
  if (model.source === "openrouter") usd.append(el("div", {}, "OpenRouter"));
  if (model.differs) {
    usd.append(el("div", { class: "note" },
      `Källorna skiljer: LiteLLM ${three.format(model.litellm[0])} / ${three.format(model.litellm[1])}, OpenRouter ${three.format(model.openrouter[0])} / ${three.format(model.openrouter[1])}`));
  }
  usd.append(...changes(model));
  tr.append(el("td", { "data-label": "Dollar per miljon tokens, in / ut", class: "groupstart" }, usd));
  return tr;
}

function render() {
  const provider = $("#provider").value, priceClass = $("#class").value;
  const maxima = {};
  for (const measure of measures) maxima[measure.id] = Math.max(...data.models.map((m) => cost(m, measure).kr ?? 0));
  const shown = data.models
    .filter((m) => (!provider || m.provider === provider) && (!priceClass || m.class === priceClass))
    .sort(compare);
  $("tbody").replaceChildren(...shown.map((m) => row(m, maxima)));
  $("#empty").hidden = shown.length > 0;
  $("#sort").value = state.key;
  $("#dir").value = String(state.dir);
  document.querySelectorAll("th[data-key]").forEach((th) => {
    if (th.dataset.key === state.key) th.setAttribute("aria-sort", state.dir === 1 ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  });
}

function header(key, label, attrs = {}) {
  const button = el("button", { type: "button" }, label);
  button.addEventListener("click", () => {
    state.dir = state.key === key ? -state.dir : 1;
    state.key = key;
    render();
  });
  return el("th", { scope: "col", "data-key": key, ...attrs }, button);
}

function build() {
  const top = el("tr", {}, header("model", "Modell", { rowspan: "2", class: "model" }));
  const bottom = el("tr");
  const options = [["model", "Leverantör och modell"]];
  const apps = new Set();
  for (const group of data.measure_groups) {
    top.append(el("th", { colspan: group.measures.length, class: "group", scope: "colgroup" }, group.name));
    group.measures.forEach((measure, i) => {
      const label = measure.unit === "per_krona" ? `${measure.name}, antal per krona` : `${measure.name}, kr`;
      const th = header(measure.id, label, { title: measure.help, class: i ? "" : "groupstart" });
      if (measure.app_url) th.append(el("a", { href: measure.app_url, rel: "noopener", class: "applink" }, `${measure.app} på GitHub ↗`));
      bottom.append(th);
      options.push([measure.id, measure.short]);
      $("#basis").append(el("li", {}, ...linked(`${measure.name}: ${measure.basis}`, measure)));
      if (measure.app && !apps.has(measure.app)) {
        apps.add(measure.app);
        $("#apps").append(el("li", {}, el("strong", {}, measure.app), `: ${measure.app_about}. `,
          measure.app_url ? el("a", { href: measure.app_url, rel: "noopener", class: "applink" }, `Se ${measure.app} på GitHub ↗`) : ""));
      }
    });
    const list = el("dl");
    group.measures.forEach((m) => list.append(el("dt", {}, ...linked(m.name, m)), el("dd", {}, m.help)));
    $("#explain").append(el("p", {}, `${group.name}. ${group.intro}`), list);
  }
  top.append(header("usd_out", "$ per miljon tokens, in / ut", { rowspan: "2", class: "groupstart" }));
  options.push(["usd_in", "Inpris per miljon"], ["usd_out", "Utpris per miljon"]);
  $("thead").append(top, bottom);

  for (const [value, label] of options) $("#sort").append(el("option", { value }, label));
  for (const m of data.models) {
    if (!$(`#provider option[value="${m.provider}"]`)) $("#provider").append(el("option", { value: m.provider }, m.provider_name));
  }
  for (const c of data.classes) $("#class").append(el("option", { value: c.id }, c.name));
  $("#classnote").textContent = data.classes
    .map((c, i) => c.min_output_usd ? `${c.name} från ${c.min_output_usd} $` : `${c.name} under ${data.classes[i - 1].min_output_usd} $`)
    .join(", ");

  $("#provider").addEventListener("change", render);
  $("#class").addEventListener("change", render);
  $("#sort").addEventListener("change", (e) => { state.key = e.target.value; render(); });
  $("#dir").addEventListener("change", (e) => { state.dir = Number(e.target.value); render(); });
}

function showAge() {
  const hours = (Date.now() - new Date(data.generated_at)) / 36e5;
  const age = hours < 1 ? "mindre än en timme" : hours < 48 ? `${Math.floor(hours)} ${Math.floor(hours) === 1 ? "timme" : "timmar"}` : `${Math.floor(hours / 24)} dygn`;
  $("#status").textContent = `Priser hämtade ${day(data.date)}, för ${age} sedan. Kurs: 1 dollar = ${data.fx.usd_sek.toLocaleString("sv-SE", { maximumFractionDigits: 2 })} kr (${day(data.fx.date)}).`;
  if (hours > 48) {
    $("#warning").textContent = `Uppgifterna är ${age} gamla. Den dagliga uppdateringen har inte fungerat, så priserna kan ha ändrats.`;
    $("#warning").hidden = false;
  }
}

async function load(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function start() {
  try {
    data = await load("data/latest.json");
  } catch (error) {
    $("#status").textContent = "Prisuppgifterna kunde inte läsas. Ladda om sidan, eller försök igen senare.";
    throw error;
  }
  const own = $("#ownpages");
  (data.providers || []).filter((p) => p.pricing_url).forEach((p, i) => {
    if (i) own.append(", ");
    own.append(link(p.pricing_url, p.name));
  });
  // Utan historik visas tabellen ändå, bara utan förändringar.
  const history = await load("data/history.json").catch(() => ({}));
  const earlier = Object.keys(history).filter((d) => d < data.date).sort();
  const limit = new Date(Date.parse(data.date) - 30 * 864e5).toISOString().slice(0, 10);
  const entry = (date) => date && { date, models: history[date].models };
  previous = entry(earlier.at(-1));
  monthAgo = entry(earlier.filter((d) => d <= limit).at(-1));
  if (monthAgo && monthAgo.date === previous.date) monthAgo = undefined;

  measures = data.measure_groups.flatMap((group) => group.measures.map((m, i) => ({ ...m, start: i === 0 })));
  state.key = data.default_sort;
  build();
  showAge();
  render();
  setInterval(showAge, 36e5);
}

start();
