"use strict";
/* Карта: завантаження OpenStreetMap, запуск багатошарової моделі (js/model.js), показ результату */

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const MAX_RADIUS = 10000;   // як у стенді: більше — забагато даних для одного запиту

const map = L.map("map").setView([49.25, 31.6], 8);
// Підкладка OpenStreetMap: актуальні назви вулиць (у підкладці Esri лишалися старі — Леніна, Фрунзе тощо)
const baseMap = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
const satellite = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 19, attribution: "Tiles &copy; Esri",
});
L.control.layers({ "Карта": baseMap, "Супутник": satellite }).addTo(map);

let circle = null, centerMarker = null;
const pointsLayer = L.layerGroup().addTo(map);
const rejectedLayer = L.layerGroup();
let rows = [], sortKey = "dist", sortDir = 1, lastResult = null;
let osmCache = null;   // { key, data } — щоб зміна налаштувань моделі не вантажила дані повторно

const $ = (id) => document.getElementById(id);
function setStatus(msg, err) { $("status").textContent = msg; $("status").className = err ? "err" : ""; }
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => Math.round(x * 100) + "%";

/* ---------- OpenStreetMap ---------- */

// Запит іде на всі сервери одночасно, береться найшвидша правильна відповідь, решта скасовуються
function overpass(query, timeoutMs) {
  const ctrls = OVERPASS.map(() => new AbortController());
  const timer = setTimeout(() => ctrls.forEach((c) => c.abort()), timeoutMs);
  const tries = OVERPASS.map((url, i) =>
    fetch(url, { method: "POST", body: "data=" + encodeURIComponent(query), signal: ctrls[i].signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } })
      .then((r) => { if (!r.ok) throw new Error(new URL(url).host + ": HTTP " + r.status); return r.json(); })
      .then((d) => {
        if (d.remark && /runtime error|timed out|out of memory/i.test(d.remark)) throw new Error(new URL(url).host + ": " + d.remark.slice(0, 80));
        ctrls.forEach((c, j) => j !== i && c.abort());
        return d;
      }));
  return Promise.any(tries)
    .catch((e) => { throw new Error((e.errors || []).map((x) => x.name === "AbortError" ? "немає відповіді" : x.message).join("; ") || "сервери не відповіли"); })
    .finally(() => clearTimeout(timer));
}

// Сервери бувають перевантажені: кілька спроб із паузою
async function overpassRetry(query, totalMs, onTry) {
  const end = Date.now() + totalMs;
  let n = 0, lastErr;
  while (Date.now() < end) {
    n++; onTry && onTry(n, lastErr);
    try { return await overpass(query, Math.min(120000, end - Date.now())); }
    catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 4000)); }
  }
  throw lastErr || new Error("сервери не відповіли");
}

// Межа області — вантажиться після першого пошуку, щоб не гальмувати його
let boundaryLoaded = false;
function loadBoundary() {
  if (boundaryLoaded) return;
  boundaryLoaded = true;
  overpass('[out:json][timeout:90];rel["boundary"="administrative"]["admin_level"="4"]["name:uk"="Черкаська область"];out geom;', 120000)
    .then((d) => {
      const rel = d.elements && d.elements[0];
      if (!rel) return;
      const lines = rel.members.filter((m) => m.type === "way" && m.geometry).map((m) => m.geometry.map((p) => [p.lat, p.lon]));
      L.polyline(lines, { color: "#12355b", weight: 2, dashArray: "6 4", interactive: false }).addTo(map);
    })
    .catch(() => { boundaryLoaded = false; });
}

/* ---------- Пошук ---------- */

function drawCircle(c, r) {
  if (circle) map.removeLayer(circle);
  if (centerMarker) map.removeLayer(centerMarker);
  circle = L.circle(c, { radius: r, color: "#d9480f", weight: 2, fillOpacity: .08 }).addTo(map);
  centerMarker = L.circleMarker(c, { radius: 5, color: "#d9480f", fillColor: "#d9480f", fillOpacity: 1 }).addTo(map);
  map.fitBounds(circle.getBounds(), { padding: [20, 20] });
}

function readOptions() {
  return {
    programs: $("opt-programs").checked,
    n: Number($("opt-n").value),
    method: $("opt-method").value,
    k: Number($("opt-k").value),
    seed: $("opt-seed").value,
  };
}

map.on("click", (e) => {
  $("coords").value = e.latlng.lat.toFixed(6) + ", " + e.latlng.lng.toFixed(6);
  search();
});

async function search() {
  const c = AddrModel.parseCenter($("coords").value);
  const r = parseFloat($("radius").value) * parseFloat($("unit").value);
  if (!c) return setStatus("Не розумію координати. Приклад: 49.4444, 32.0598", true);
  if (!(r > 0)) return setStatus("Радіус має бути більшим за нуль.", true);
  if (r > MAX_RADIUS) return setStatus("Максимум 10 км — інакше сервер не впорається.", true);
  const opt = readOptions();
  if (!opt.programs && !(opt.n >= 1)) return setStatus("Увімкни 10 програм або вкажи кількість згенерованих версій.", true);

  drawCircle(c, r);
  pointsLayer.clearLayers(); rejectedLayer.clearLayers();
  $("go").disabled = true;
  const t0 = Date.now(), tData = performance.now();
  let extra = "";
  const show = () => setStatus(`Завантажую дані OpenStreetMap… ${Math.round((Date.now() - t0) / 1000)} с ${extra}`);
  let tick = null;
  try {
    const key = `${c[0]}|${c[1]}|${Math.ceil(r)}`;
    if (!osmCache || osmCache.key !== key) {
      show(); tick = setInterval(show, 1000);
      const data = await overpassRetry(AddrModel.buildAutoQuery(c[0], c[1], r), 240000, (k, err) => {
        extra = k > 1 ? `(сервери зайняті, спроба ${k}${err ? ": " + err.message : ""})` : ""; show();
      });
      clearInterval(tick); tick = null;
      osmCache = { key, data };
    }
    setStatus("Рахую: перший рівень (версії програми) і другий рівень (голосування)…");
    await new Promise((res) => setTimeout(res, 30));   // дати браузеру показати статус
    const t1 = performance.now();
    const R = AddrModel.runModel(osmCache.data, c[0], c[1], r, opt);
    lastResult = R;
    rows = R.addresses.filter((a) => a.lat != null).map((a) => ({ ...a }));
    drawPoints();
    renderModel(R);
    sortKey = "dist"; sortDir = 1;
    render();
    setStatus(R.count
      ? `Готово: ${R.count} адрес (модель з ${R.nVersions} версій). Дані — ${((t1 - tData) / 1000).toFixed(1)} с, модель — ${((performance.now() - t1) / 1000).toFixed(1)} с.`
      : "У цьому колі модель не знайшла адрес.");
    loadBoundary();
  } catch (e) {
    console.error(e);
    setStatus("Не вдалося отримати дані (" + e.message + "). Спробуй ще раз, вимкни VPN або зменш радіус.", true);
  } finally {
    if (tick) clearInterval(tick);
    $("go").disabled = false;
  }
}

function drawPoints() {
  for (const x of rows) {
    const label = esc([x.street, x.house].filter(Boolean).join(", ")) + `<br>знайшли ${x.votes} з ${lastResult.nVersions} версій (${pct(x.support)})`;
    if (x.accepted) {
      const color = x.support >= 0.9 ? "#1b7f3b" : "#2f6fb3";
      L.circleMarker([x.lat, x.lon], { radius: 4, color, weight: 1, fillColor: color, fillOpacity: .85 }).bindTooltip(label).addTo(pointsLayer);
    } else {
      L.circleMarker([x.lat, x.lon], { radius: 3, color: "#98a2b3", weight: 1, fillOpacity: .6 }).bindTooltip(label + "<br>відкинута моделлю").addTo(rejectedLayer);
    }
  }
}

$("show-rejected").addEventListener("change", (e) => {
  if (e.target.checked) rejectedLayer.addTo(map); else map.removeLayer(rejectedLayer);
  render();
});

/* ---------- Пояснення моделі ---------- */

function renderModel(R) {
  const o = R.options;
  const nProg = R.programs.filter((p) => p.kind === "program").length;
  const nGen = R.nVersions - nProg;
  const parts = [nProg ? `${nProg} справжніх програм` : "", nGen ? `${nGen} згенерованих версій (зерно ${esc(o.seed)})` : ""].filter(Boolean).join(" і ");
  const rejected = R.addresses.filter((a) => !a.accepted).length;
  const method = o.method === "vote" ? "Просте голосування" : "Зважене голосування";
  const weightNote = o.method === "vote" ? "кожна версія має один голос"
    : "голос кожної версії тим вагоміший, чим більше її список збігається зі списком простого голосування (індекс Жаккара)";
  const prog = R.programs.filter((p) => p.kind === "program");
  $("model-summary").innerHTML = `
    <p><b>Перший рівень.</b> Ті самі дані OpenStreetMap порахували ${parts}. Вони знайшли від <b>${R.min}</b> до <b>${R.max}</b> адрес (медіана ${R.median}).</p>
    <p><b>Другий рівень.</b> ${method}: ${weightNote}. Адреса входить у результат, якщо за неї віддано щонайменше <b>${o.k}%</b> голосів.</p>
    <p><b>Результат моделі: ${R.count} адрес.</b> Ще ${rejected} адрес знайшла меншість версій, тож модель їх відкинула (їх можна показати на карті сірим).</p>
    ${prog.length ? `<p class="hint">Для порівняння, окремі програми: ${prog.map((p) => `${esc(p.name)} — ${p.count}`).join("; ")}.</p>` : ""}`;
  $("versions-table").innerHTML = `<table><thead><tr><th>Версія</th><th>Адрес</th><th>Вага в голосуванні</th><th>Як рахує</th></tr></thead><tbody>${
    R.programs.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.count}</td><td class="num">${(p.weight * 100).toFixed(2)}%</td><td class="muted">${esc(p.desc)}</td></tr>`).join("")
  }</tbody></table>`;
  $("model-box").classList.remove("hidden");
}

/* ---------- Таблиця ---------- */

function collator(a, b) {
  if (typeof a === "number" || typeof b === "number") return (a ?? 0) - (b ?? 0);
  return String(a).localeCompare(String(b), "uk", { numeric: true });
}

function visibleRows() {
  const f = $("filter").value.trim().toLowerCase();
  const withRejected = $("show-rejected").checked;
  let list = rows.filter((x) => x.accepted || withRejected);
  list = list.sort((a, b) => sortDir * (collator(a[sortKey], b[sortKey]) || collator(a.street, b.street) || collator(a.house, b.house)));
  if (f) list = list.filter((x) => (x.city + " " + x.street + " " + x.house).toLowerCase().includes(f));
  return list;
}

function render() {
  const list = visibleRows();
  const total = rows.filter((x) => x.accepted || $("show-rejected").checked).length;
  $("count").textContent = `Адреси (${list.length}${list.length !== total ? " з " + total : ""})`;
  $("tbody").innerHTML = list.length ? list.map((x, i) => `<tr data-lat="${x.lat}" data-lon="${x.lon}"${x.accepted ? "" : ' style="color:#98a2b3"'}>
      <td class="num">${i + 1}</td><td>${esc(x.city || "—")}</td><td>${esc(x.street || "—")}</td>
      <td>${esc(x.house)}</td><td class="num">${x.dist}</td><td class="num">${pct(x.support)}${x.accepted ? "" : " (відкинута)"}</td>
      <td>${x.lat.toFixed(6)}, ${x.lon.toFixed(6)}</td></tr>`).join("")
    : `<tr><td colspan="7" class="empty">${rows.length ? "Нічого не знайдено." : "Ще нічого не шукали."}</td></tr>`;
}

document.querySelectorAll("th[data-k]").forEach((th) => th.addEventListener("click", () => {
  const k = th.dataset.k === "i" ? "dist" : th.dataset.k;
  sortDir = sortKey === k ? -sortDir : (k === "support" ? -1 : 1); sortKey = k; render();
}));

$("tbody").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-lat]");
  if (!tr) return;
  const p = [+tr.dataset.lat, +tr.dataset.lon];
  map.setView(p, 18);
  L.popup().setLatLng(p).setContent(esc(tr.children[2].textContent + ", " + tr.children[3].textContent)).openOn(map);
  window.scrollTo({ top: 0, behavior: "smooth" });
});

function toTable(sep) {
  const head = ["№", "Населений пункт", "Вулиця", "Будинок", "Відстань, м", "Впевненість, %", "Версій знайшли", "У результаті моделі", "Широта", "Довгота"];
  const q = (v) => sep === "," ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  return [head.map(q).join(sep)].concat(visibleRows().map((x, i) =>
    [i + 1, x.city, x.street, x.house, x.dist, Math.round(x.support * 100), `${x.votes} з ${lastResult.nVersions}`, x.accepted ? "так" : "ні",
      x.lat.toFixed(6), x.lon.toFixed(6)].map(q).join(sep))).join("\n");
}

$("copy").addEventListener("click", async () => {
  if (!rows.length) return setStatus("Спершу знайди адреси.", true);
  try { await navigator.clipboard.writeText(toTable("\t")); setStatus("Таблицю скопійовано — встав у Excel чи Google Таблиці."); }
  catch { setStatus("Не вийшло скопіювати.", true); }
});

$("csv").addEventListener("click", () => {
  if (!rows.length) return setStatus("Спершу знайди адреси.", true);
  const blob = new Blob(["\uFEFF" + toTable(",")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "adresy.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return setStatus("Браузер не дає доступу до геолокації.", true);
  setStatus("Визначаю, де ти…");
  navigator.geolocation.getCurrentPosition(
    (p) => { $("coords").value = p.coords.latitude.toFixed(6) + ", " + p.coords.longitude.toFixed(6); search(); },
    () => setStatus("Не вдалося визначити місце. Дозволь доступ до геолокації (працює лише на сайті з https).", true),
    { enableHighAccuracy: true, timeout: 15000 });
});

$("filter").addEventListener("input", render);
$("go").addEventListener("click", search);
["coords", "radius"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") search(); }));
