/*
 * Багатошарова модель підрахунку адрес у колі.
 *
 * Перший рівень — багато незалежних версій програми (10 справжніх програм
 * map, map_test … map_test9 і N згенерованих версій). Кожна по-своєму рахує
 * адреси з одного й того самого завантаження OpenStreetMap.
 * Другий рівень — голосування: адреса потрапляє в результат, якщо її знайшла
 * достатня частка версій.
 *
 * Код першого рівня, нормалізації адрес і голосування перенесено зі стенду
 * map_test11 без змін, щоб карта давала той самий результат, що й стенд.
 */
(function (root) {
"use strict";

/* ===================== Генератор випадкових чисел із зерном ===================== */

// Перетворює рядок-зерно на 32-бітне число (хеш cyrb53, спрощений)
function hashSeed(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  return h1 >>> 0;
}

// Mulberry32: та сама послідовність при тому самому зерні
function makeRng(seedStr) {
  let a = hashSeed(String(seedStr));
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ===================== Нормалізація адрес ===================== */

const STREET_TYPES = [
  [/^(вулиця|вулиці|вул|ул|улица)$/, "вул"],
  [/^(провулок|пров|пер|переулок)$/, "пров"],
  [/^(бульвар|бульв|б-р)$/, "бульв"],
  [/^(проспект|просп|пр-т)$/, "просп"],
];
const LATIN_TO_CYR = { a: "а", e: "е", o: "о", c: "с", i: "і", k: "к", b: "в", m: "м", h: "н", p: "р", x: "х", t: "т", y: "у" };

function normText(s) {
  return String(s ?? "").toLowerCase()
    .replace(/[’ʼ‘`´]/g, "'")
    .replace(/[«»"„“”]/g, "")
    .replace(/\s+/g, " ").trim();
}

function normStreet(s, typeMode) {
  const tokens = normText(s).replace(/\./g, ". ").replace(/,/g, " ").split(" ").filter(Boolean);
  let type = "";
  const rest = [];
  for (const tok of tokens) {
    const bare = tok.replace(/\.+$/, "");
    const t = STREET_TYPES.find(([re]) => re.test(bare));
    if (t) { if (!type) type = t[1]; }
    else if (bare) rest.push(bare);
  }
  const name = rest.join(" ");
  return typeMode === "unify" && type ? type + " " + name : name;
}

function normHouse(h) {
  let s = normText(h).replace(/^(будинок|буд\.?|б\.)\s*/, "");
  s = s.replace(/[a-z]/g, (c) => LATIN_TO_CYR[c] || c);
  s = s.replace(/(\d)[\s\-–]+(?=[а-яіїєґ])/g, "$1");
  return s.replace(/\s+/g, "");
}

function addrKey(a, opts) {
  const k = normStreet(a.street, opts.typeMode) + "|" + normHouse(a.house);
  return opts.useCity ? normText(a.city) + "|" + k : k;
}

const showAddr = (a) => [a.street, a.house].filter(Boolean).join(", ") + (a.city ? " (" + a.city + ")" : "");

/* ===================== Другий рівень (зі стенду map_test11) ===================== */

function median(arr) {
  const s = [...arr].sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function trimmedMean(arr, p) {
  const s = [...arr].sort((a, b) => a - b), n = s.length;
  const g = Math.floor(n * p);
  const kept = s.slice(g, n - g);
  if (!kept.length) return median(s);
  return kept.reduce((a, b) => a + b, 0) / kept.length;
}

// Голосування: адреса проходить, якщо її знайшли щонайменше k% вибраних версій
function voteSet(D, chosen, k, cnt) {
  cnt.fill(0);
  for (const vi of chosen) for (const a of D.versions[vi].members) cnt[a]++;
  const need = k * chosen.length - 1e-9;
  const res = [];
  for (let a = 0; a < cnt.length; a++) if (cnt[a] > 0 && cnt[a] * 100 >= need) res.push(a);
  return res;
}

// Зважене голосування: вага версії = схожість її списку з консенсусом (індекс Жаккара)
function weightedVoteSet(D, chosen, k, cnt, mark, wsum) {
  const cons = voteSet(D, chosen, k, cnt);
  mark.fill(0);
  for (const a of cons) mark[a] = 1;
  const weights = chosen.map((vi) => {
    const m = D.versions[vi].members;
    let inter = 0;
    for (const a of m) inter += mark[a];
    const uni = m.length + cons.length - inter;
    return uni ? inter / uni : 0;
  });
  let W = weights.reduce((a, b) => a + b, 0);
  const w = W > 0 ? weights : weights.map(() => 1);
  if (W <= 0) W = w.length;
  wsum.fill(0);
  chosen.forEach((vi, j) => { for (const a of D.versions[vi].members) wsum[a] += w[j]; });
  const res = [];
  for (let a = 0; a < wsum.length; a++) if (wsum[a] > 0 && (wsum[a] / W) * 100 >= k - 1e-9) res.push(a);
  return { set: res, weights: w.map((x) => x / W) };
}


/* ===================== Перший рівень (зі стенду map_test11) ===================== */

const PLACE_EXTRA = 5000;

function hav(R, lat1, lon1, lat2, lon2) {
  const k = Math.PI / 180;
  const dLat = (lat2 - lat1) * k, dLon = (lon2 - lon1) * k;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * k) * Math.cos(lat2 * k) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const distOSM = (a, b, c, d) => hav(6371008.8, a, b, c, d);
const distLeaflet = (a, b, c, d) => hav(6371000, a, b, c, d);

function parseCenter(s) {
  const n = (String(s).replace(/,(?=\d)/g, ".").match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  if (n.length < 2) return null;
  let [lat, lon] = n;
  if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) [lat, lon] = [lon, lat];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}

// Один запит на всі версії: усі об'єкти з номером будинку в колі (з повною геометрією)
// і населені пункти в колі + 5 км (їх використовують т1 і т4)
function buildAutoQuery(lat, lon, r) {
  return `[out:json][timeout:90];
nwr["addr:housenumber"](around:${Math.ceil(r)},${lat},${lon});
out tags geom;
node["place"~"^(city|town|village|hamlet)$"](around:${Math.ceil(r + PLACE_EXTRA)},${lat},${lon});
out tags;`;
}

async function fetchOverpass(query, onStatus) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of OVERPASS_URLS) {
      onStatus && onStatus(`Завантажую дані з OpenStreetMap (${new URL(url).host}, спроба ${attempt + 1})…` + (lastErr ? ` Попередній сервер: ${lastErr.message}.` : ""));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120000);
      try {
        const res = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(query), signal: ctrl.signal,
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        if (data.remark && /runtime error|timed out|out of memory/i.test(data.remark)) throw new Error(data.remark.slice(0, 80));
        return data;
      } catch (e) {
        lastErr = new Error(`${new URL(url).host}: ${e.name === "AbortError" ? "немає відповіді" : e.message}`);
      } finally { clearTimeout(timer); }
      await sleep(3000);
    }
    await sleep(10000);
  }
  throw lastErr || new Error("сервери не відповіли");
}

// Готуємо елементи: центр рамки (як «out center» в Overpass) і середнє вершин (як у «осн» через OSM API)
function prepareOsm(data) {
  const addr = [], places = [];
  for (const el of data.elements || []) {
    const t = el.tags || {};
    if (el.type === "node" && !t["addr:housenumber"]) { places.push(el); continue; }
    const e = { type: el.type, id: el.id, tags: t };
    if (el.type === "node") { e.lat = el.lat; e.lon = el.lon; }
    else {
      const pts = [];
      if (el.type === "way") (el.geometry || []).forEach((p) => p && pts.push(p));
      else for (const m of el.members || []) {
        if (m.type === "node" && m.lat != null) pts.push(m);
        else (m.geometry || []).forEach((p) => p && pts.push(p));
      }
      let b = el.bounds;
      if (!b && pts.length) {
        b = { minlat: Infinity, minlon: Infinity, maxlat: -Infinity, maxlon: -Infinity };
        for (const p of pts) { b.minlat = Math.min(b.minlat, p.lat); b.maxlat = Math.max(b.maxlat, p.lat); b.minlon = Math.min(b.minlon, p.lon); b.maxlon = Math.max(b.maxlon, p.lon); }
      }
      if (b) e.center = { lat: (b.minlat + b.maxlat) / 2, lon: (b.minlon + b.maxlon) / 2 };
      if (el.type === "way" && pts.length) e.mean = { lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length, lon: pts.reduce((a, p) => a + p.lon, 0) / pts.length };
    }
    addr.push(e);
  }
  return { addr, places };
}

const llOf = (el) => [el.lat ?? el.center?.lat, el.lon ?? el.center?.lon];

// ----- Логіка кожної програми (перенесено з її коду; змінено лише вхід і вихід) -----

const AUTO_VERSIONS = [
  { key: "osn", name: "осн (map)", run(D, lat, lon, r) {
    // до 2,5 км — дані з OSM API: лише точки й контури, центр = середнє вершин; далі — Overpass
    const seen = new Set(), rows = [];
    for (const el of D.addr) {
      let la, lo;
      if (r <= 2500) {
        if (el.type === "relation") continue;
        if (el.type === "node") { la = el.lat; lo = el.lon; } else if (el.mean) { la = el.mean.lat; lo = el.mean.lon; } else continue;
      } else [la, lo] = llOf(el);
      if (la == null) continue;
      if (distOSM(lat, lon, la, lo) > r) continue;
      const t = el.tags;
      const street = t["addr:street"] || t["addr:place"] || "";
      const city = t["addr:city"] || (t["addr:street"] ? t["addr:place"] : "") || t["addr:village"] || t["addr:town"] || "";
      const house = t["addr:housenumber"];
      const key = city + "|" + street + "|" + house;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ city, street, house });
    }
    return rows;
  } },
  { key: "t1", name: "т1 (map_test)", run(D, lat, lon, r) {
    const places = [];
    for (const p of D.places) { const t = p.tags || {}; if (t.place && t.name) places.push({ name: t["name:uk"] || t.name, lat: p.lat, lon: p.lon }); }
    const byKey = new Map();
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null || lo == null) continue;
      const t = el.tags;
      const dist = distOSM(lat, lon, la, lo);
      if (dist > r) continue;
      let settlement = t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:hamlet"] || "";
      let street = t["addr:street"] || "";
      const ap = t["addr:place"] || "";
      if (ap) {
        if (!settlement && street) settlement = ap;
        else if (!street && ap !== settlement) street = ap;
      }
      if (!settlement && places.length) {
        let best = null, bestD = Infinity;
        for (const p of places) { const d = distOSM(la, lo, p.lat, p.lon); if (d < bestD) { bestD = d; best = p; } }
        if (best && bestD <= PLACE_EXTRA && best.name !== street) settlement = best.name;
      }
      const house = t["addr:housenumber"];
      const address = [settlement, street, house].filter(Boolean).join(", ");
      const key = address.toLowerCase().replace(/\s+/g, " ");
      const prev = byKey.get(key);
      if (!prev || dist < prev.dist) byKey.set(key, { city: settlement, street, house, dist });
    }
    return [...byKey.values()];
  } },
  { key: "t2", name: "т2 (map_test2)", run(D, lat, lon, r) {
    // без прибирання дублікатів; відстань округлюється до метра перед порівнянням
    const rows = [];
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null) continue;
      const t = el.tags;
      if (Math.round(distOSM(lat, lon, la, lo)) > r) continue;
      rows.push({ street: t["addr:street"] || t["addr:place"] || "", house: t["addr:housenumber"] || "", city: t["addr:city"] || t["addr:village"] || t["addr:town"] || "" });
    }
    const cities = new Set(rows.map((x) => x.city).filter(Boolean));
    if (cities.size === 1) { const only = [...cities][0]; rows.forEach((x) => { if (!x.city) x.city = only; }); }
    return rows;
  } },
  { key: "t3", name: "т3 (map_test3)", run(D, lat, lon, r) {
    const best = new Map();
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null || lo == null) continue;
      const dist = distOSM(lat, lon, la, lo);
      if (dist > r) continue;
      const t = el.tags;
      const row = { street: t["addr:street"] || t["addr:place"] || "", house: t["addr:housenumber"] || "", city: t["addr:city"] || t["addr:village"] || t["addr:town"] || t["addr:hamlet"] || "", dist: Math.round(dist) };
      const key = [row.street, row.house, row.city].join("|").toLowerCase();
      const prev = best.get(key);
      if (!prev || row.dist < prev.dist) best.set(key, row);
    }
    return [...best.values()];
  } },
  { key: "t4", name: "т4 (map_test4)", run(D, lat, lon, r) {
    const places = [];
    for (const p of D.places) { const t = p.tags || {}; if (t.place && (t["name:uk"] || t.name)) places.push({ name: t["name:uk"] || t.name, lat: p.lat, lon: p.lon }); }
    const nearest = (la, lo) => { let b = null, bd = Infinity; for (const p of places) { const d = distOSM(la, lo, p.lat, p.lon); if (d < bd) { bd = d; b = p.name; } } return b; };
    const seen = new Map();
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null) continue;
      const dist = distOSM(lat, lon, la, lo);
      if (dist > r) continue;
      const t = el.tags;
      let city = t["addr:city"] || t["addr:place"] || "";
      if (!city) city = nearest(la, lo) || "";
      const row = { city, street: t["addr:street"] || "", house: t["addr:housenumber"], dist: Math.round(dist) };
      const key = [row.city, row.street, row.house].join("|").toLowerCase();
      const prev = seen.get(key);
      if (!prev || prev.dist > row.dist) seen.set(key, row);
    }
    return [...seen.values()];
  } },
  { key: "t5", name: "т5 (map_test5)", run(D, lat, lon, r) {
    const seen = new Map();
    for (const el of D.addr) {
      const p = el.type === "node" ? el : el.center;
      if (!p) continue;
      const d = distOSM(lat, lon, p.lat, p.lon);
      if (d > r) continue;
      const t = el.tags;
      const settlement = t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:hamlet"] || (!t["addr:street"] ? t["addr:place"] : "") || "";
      const street = t["addr:street"] || (t["addr:city"] && t["addr:place"]) || "";
      const row = { city: settlement, street, house: t["addr:housenumber"] || "", dist: d };
      const k = [row.city, row.street, row.house].join("|").toLowerCase();
      const prev = seen.get(k);
      if (!prev || d < prev.dist) seen.set(k, row);
    }
    return [...seen.values()];
  } },
  { key: "t6", name: "т6 (map_test6)", run(D, lat, lon, r) {
    const seen = new Set(), rows = [];
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null || lo == null) continue;
      if (distOSM(lat, lon, la, lo) > r) continue;
      const t = el.tags;
      const street = t["addr:street"] || t["addr:place"] || "";
      const house = t["addr:housenumber"];
      const settlement = t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:hamlet"] || t["addr:suburb"] || "";
      const k = `${settlement}|${street}|${house}`.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({ city: settlement, street, house });
    }
    return rows;
  } },
  { key: "t7", name: "т7 (map_test7)", run(D, lat, lon, r) {
    const seen = new Set(), rows = [];
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null || lo == null) continue;
      if (distOSM(lat, lon, la, lo) > r) continue;
      const t = el.tags;
      const street = t["addr:street"] || t["addr:place"] || "";
      const city = t["addr:city"] || t["addr:village"] || t["addr:town"] || t["addr:hamlet"] || "";
      const house = t["addr:housenumber"] || "";
      const key = [city, street, house].join("|").toLowerCase();
      if (seen.has(key) && street) continue;
      seen.add(key);
      rows.push({ city, street, house });
    }
    return rows;
  } },
  { key: "t8", name: "т8 (map_test8)", run(D, lat, lon, r) {
    const out = [];
    for (const el of D.addr) {
      const [la, lo] = llOf(el);
      if (la == null || lo == null) continue;
      const dist = distOSM(lat, lon, la, lo);
      if (dist > r) continue;
      const t = el.tags;
      const street = t["addr:street"] || t["addr:place"] || "";
      const city = t["addr:city"] || (t["addr:street"] ? t["addr:place"] : "") || t["addr:village"] || t["addr:town"] || "";
      out.push({ city, street, house: t["addr:housenumber"] || "", dist: Math.round(dist) });
    }
    out.sort((a, b) => a.dist - b.dist);
    const seen = new Set();
    return out.filter((x) => {
      const k = `${x.city}|${x.street}|${x.house}`.toLowerCase().replace(/\s+/g, " ");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  } },
  { key: "t9", name: "т9 (map_test9)", run(D, lat, lon, r) {
    // та сама адреса ближче 50 м вважається дублікатом
    const seen = new Map(), out = [];
    for (const el of D.addr) {
      const t = el.tags;
      const [la, lo] = llOf(el);
      if (la == null || lo == null || !t["addr:housenumber"]) continue;
      const dist = distLeaflet(lat, lon, la, lo);
      if (dist > r) continue;
      const street = t["addr:street"] || t["addr:place"] || "";
      const city = t["addr:city"] || t["addr:village"] || t["addr:town"] || t["addr:hamlet"] || (t["addr:street"] && t["addr:place"]) || "";
      const house = t["addr:housenumber"];
      const key = [city, street, house].map((s) => s.toLowerCase().trim()).join("|");
      const prev = seen.get(key);
      if (prev && distLeaflet(prev.lat, prev.lon, la, lo) < 50) {
        if (dist < prev.dist) Object.assign(prev, { lat: la, lon: lo, dist });
        continue;
      }
      const row = { city, street, house, lat: la, lon: lo, dist };
      seen.set(key, row);
      out.push(row);
    }
    return out;
  } },
];

/* ----- Генератор версій: випадкові комбінації виборів, якими відрізняються 10 програм ----- */

// Кожен вибір має варіанти й частоту, з якою він трапився серед 10 справжніх програм (осн, т1…т9)
const CHOICES = [
  { key: "center", title: "центр будівлі", opts: [
    { v: "bbox", w: 9, label: "центр рамки (Overpass)" },
    { v: "mean", w: 1, label: "середнє вершин, без relation (OSM API)" } ] },
  { key: "round", title: "відстань", opts: [
    { v: false, w: 9, label: "точна" },
    { v: true, w: 1, label: "округлена до метра" } ] },
  { key: "earth", title: "радіус Землі", opts: [
    { v: 6371008.8, w: 9, label: "6371008,8 м" },
    { v: 6371000, w: 1, label: "6371000 м" } ] },
  { key: "street", title: "вулиця", opts: [
    { v: "streetOrPlace", w: 9, label: "addr:street або addr:place" },
    { v: "streetOnly", w: 1, label: "лише addr:street" } ] },
  { key: "city", title: "населений пункт", opts: [
    { v: "A", w: 2, label: "city / place при вулиці / village / town" },
    { v: "B", w: 3, label: "city / village / town / hamlet" },
    { v: "C", w: 1, label: "city / town / village / hamlet / suburb" },
    { v: "D", w: 2, label: "city / town / village / hamlet / place без вулиці" },
    { v: "E", w: 1, label: "city / village / town / hamlet / place при вулиці" },
    { v: "F", w: 1, label: "city / place" } ] },
  { key: "guess", title: "вгадування пункту", opts: [
    { v: "none", w: 8, label: "не вгадувати" },
    { v: "near5", w: 1, label: "найближчий place до 5 км" },
    { v: "nearest", w: 1, label: "найближчий place" } ] },
  { key: "dedup", title: "дублікати", opts: [
    { v: "none", w: 1, label: "не прибирати" },
    { v: "exact", w: 1, label: "точний збіг" },
    { v: "lower", w: 4, label: "збіг без регістру" },
    { v: "lowerSpace", w: 2, label: "збіг без регістру й зайвих пробілів" },
    { v: "keepNoStreet", w: 1, label: "без регістру, крім адрес без вулиці" },
    { v: "near50", w: 1, label: "та сама адреса ближче 50 м" } ] },
];

function pickWeighted(rng, opts) {
  const total = opts.reduce((s, o) => s + o.w, 0);
  let x = rng() * total;
  for (const o of opts) { if ((x -= o.w) < 0) return o; }
  return opts[opts.length - 1];
}

function generateConfigs(N, seed) {
  const rng = makeRng(`${seed}|versii`);
  const out = [];
  for (let i = 0; i < N; i++) {
    const cfg = {}, desc = [];
    for (const ch of CHOICES) { const o = pickWeighted(rng, ch.opts); cfg[ch.key] = o.v; desc.push(`${ch.title}: ${o.label}`); }
    out.push({ cfg, desc: desc.join("; ") });
  }
  return out;
}

function cityOf(t, mode) {
  const s = t["addr:street"], p = t["addr:place"];
  switch (mode) {
    case "A": return t["addr:city"] || (s ? p : "") || t["addr:village"] || t["addr:town"] || "";
    case "B": return t["addr:city"] || t["addr:village"] || t["addr:town"] || t["addr:hamlet"] || "";
    case "C": return t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:hamlet"] || t["addr:suburb"] || "";
    case "D": return t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:hamlet"] || (!s ? p : "") || "";
    case "E": return t["addr:city"] || t["addr:village"] || t["addr:town"] || t["addr:hamlet"] || (s && p) || "";
    case "F": return t["addr:city"] || p || "";
  }
  return "";
}

function runConfig(D, lat, lon, r, cfg) {
  const dist = (a, b, c, d) => hav(cfg.earth, a, b, c, d);
  const places = D.places.filter((p) => p.tags && p.tags.place && (p.tags["name:uk"] || p.tags.name))
    .map((p) => ({ name: p.tags["name:uk"] || p.tags.name, lat: p.lat, lon: p.lon }));
  const rows = [];
  for (const el of D.addr) {
    let la, lo;
    if (cfg.center === "mean") {
      if (el.type === "relation") continue;
      if (el.type === "node") { la = el.lat; lo = el.lon; } else if (el.mean) { la = el.mean.lat; lo = el.mean.lon; } else continue;
    } else [la, lo] = llOf(el);
    if (la == null || lo == null) continue;
    let d = dist(lat, lon, la, lo);
    if (cfg.round) d = Math.round(d);
    if (d > r) continue;
    const t = el.tags;
    const street = cfg.street === "streetOnly" ? (t["addr:street"] || "") : (t["addr:street"] || t["addr:place"] || "");
    let city = cityOf(t, cfg.city);
    if (!city && cfg.guess !== "none" && places.length) {
      let best = null, bd = Infinity;
      for (const p of places) { const x = dist(la, lo, p.lat, p.lon); if (x < bd) { bd = x; best = p; } }
      if (best && (cfg.guess === "nearest" || bd <= PLACE_EXTRA)) city = best.name;
    }
    rows.push({ city, street, house: t["addr:housenumber"] || "", lat: la, lon: lo, dist: d });
  }
  if (cfg.dedup === "none") return rows;
  if (cfg.dedup === "near50") {
    const seen = new Map(), out = [];
    for (const row of rows) {
      const key = [row.city, row.street, row.house].map((s) => s.toLowerCase().trim()).join("|");
      const prev = seen.get(key);
      if (prev && dist(prev.lat, prev.lon, row.lat, row.lon) < 50) {
        if (row.dist < prev.dist) Object.assign(prev, { lat: row.lat, lon: row.lon, dist: row.dist });
        continue;
      }
      seen.set(key, row);
      out.push(row);
    }
    return out;
  }
  const seen = new Set(), out = [];
  for (const row of rows) {
    let k = `${row.city}|${row.street}|${row.house}`;
    if (cfg.dedup !== "exact") k = k.toLowerCase();
    if (cfg.dedup === "lowerSpace") k = k.replace(/\s+/g, " ");
    if (seen.has(k) && !(cfg.dedup === "keepNoStreet" && !row.street)) continue;
    seen.add(k);
    out.push(row);
  }
  return out;
}


/* ===================== Модель для карти: перший рівень → другий рівень ===================== */

const DEFAULTS = {
  programs: true,       // брати 10 справжніх програм (осн, т1…т9)
  n: 100,               // скільки згенерованих версій додати
  seed: "12345",        // зерно генератора: те саме зерно → той самий результат
  method: "wvote",      // "wvote" — зважене голосування, "vote" — просте голосування
  k: 50,                // поріг голосування, %
  typeMode: "unify",    // тип вулиці: уніфікувати (як у стенді за замовчуванням)
  useCity: false,       // не враховувати населений пункт при злитті (як у стенді за замовчуванням)
};

// Перший рівень: усі версії рахують адреси з тих самих даних
function firstLevel(D, lat, lon, r, opt) {
  const versions = [];
  if (opt.programs) for (const v of AUTO_VERSIONS)
    versions.push({ name: v.name, kind: "program", desc: "програма " + v.name, rows: v.run(D, lat, lon, r) });
  if (opt.n > 0) generateConfigs(opt.n, opt.seed).forEach((g, i) =>
    versions.push({ name: "Г" + (i + 1), kind: "generated", desc: g.desc, rows: runConfig(D, lat, lon, r, g.cfg) }));
  return versions;
}

const mostCommon = (m) => { let best = "", bn = 0; for (const [k, n] of m) if (k && n > bn) { bn = n; best = k; } return best; };
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);

// Координати для кожної нормалізованої адреси: найближчий до центру об'єкт OSM з такою адресою
function coordIndex(D, lat, lon, normOpts) {
  const idx = new Map();
  const put = (key, la, lo) => {
    const d = distOSM(lat, lon, la, lo);
    const prev = idx.get(key);
    if (!prev || d < prev.dist) idx.set(key, { lat: la, lon: lo, dist: d });
  };
  for (const el of D.addr) {
    let [la, lo] = llOf(el);
    if (la == null && el.mean) { la = el.mean.lat; lo = el.mean.lon; }
    if (la == null || lo == null) continue;
    const t = el.tags, house = t["addr:housenumber"] || "";
    put(addrKey({ street: t["addr:street"] || t["addr:place"] || "", house, city: "" }, normOpts), la, lo);
    if (!t["addr:street"]) put(addrKey({ street: "", house, city: "" }, normOpts), la, lo);
  }
  return idx;
}

// Другий рівень: нормалізуємо адреси всіх версій і голосуємо
function secondLevel(versions, D, lat, lon, opt) {
  const normOpts = { typeMode: opt.typeMode, useCity: opt.useCity };
  const universe = new Map(), info = [];
  const prepared = versions.map((v) => {
    const set = new Set();
    for (const a of v.rows) {
      const key = addrKey(a, normOpts);
      let i = universe.get(key);
      if (i === undefined) { i = info.length; universe.set(key, i); info.push({ key, city: new Map(), street: new Map(), house: new Map() }); }
      const inf = info[i];
      bump(inf.city, a.city || ""); bump(inf.street, a.street || ""); bump(inf.house, String(a.house ?? ""));
      set.add(i);
    }
    return { name: v.name, members: Int32Array.from(set).sort(), count: v.rows.length };
  });
  const U = info.length, N = prepared.length;
  const M = { versions: prepared };
  const chosen = prepared.map((_, i) => i);
  const cnt = new Int32Array(U), mark = new Uint8Array(U), wsum = new Float64Array(U);

  let set, weights;
  if (opt.method === "vote") {
    set = voteSet(M, chosen, opt.k, cnt);
    weights = chosen.map(() => 1 / N);
  } else {
    const r = weightedVoteSet(M, chosen, opt.k, cnt, mark, wsum);
    set = r.set; weights = r.weights;
  }
  // підтримка адреси: частка голосів (для зваженого — сума нормованих ваг версій, що її знайшли)
  const support = new Float64Array(U), votes = new Int32Array(U);
  prepared.forEach((v, j) => { for (const a of v.members) { support[a] += weights[j]; votes[a]++; } });

  const accepted = new Uint8Array(U);
  for (const a of set) accepted[a] = 1;
  const coords = coordIndex(D, lat, lon, normOpts);
  const addresses = info.map((inf, a) => {
    const c = coords.get(inf.key) || coords.get(addrKey({ street: "", house: mostCommon(inf.house), city: "" }, normOpts));
    const street = mostCommon(inf.street);
    inf.city.delete(street);   // addr:place без вулиці деякі версії ставлять і як вулицю, і як пункт
    return {
      city: mostCommon(inf.city), street, house: mostCommon(inf.house),
      lat: c ? c.lat : null, lon: c ? c.lon : null, dist: c ? Math.round(c.dist) : null,
      votes: votes[a], support: Math.min(1, support[a]), accepted: !!accepted[a],
    };
  });

  const counts = prepared.map((v) => v.count);
  return {
    addresses,
    count: set.length,
    nVersions: N,
    counts,
    median: N ? median(counts) : 0,
    min: N ? Math.min(...counts) : 0,
    max: N ? Math.max(...counts) : 0,
    programs: versions.map((v, j) => ({ name: v.name, kind: v.kind, desc: v.desc, count: v.rows.length, unique: prepared[j].members.length, weight: weights[j] })),
  };
}

function runModel(osmData, lat, lon, r, options) {
  const opt = Object.assign({}, DEFAULTS, options || {});
  opt.k = Math.min(100, Math.max(1, Number(opt.k) || DEFAULTS.k));
  opt.n = Math.max(0, Math.min(1000, Math.round(Number(opt.n) || 0)));
  opt.seed = String(opt.seed || "").trim() || DEFAULTS.seed;
  if (!opt.programs && !opt.n) throw new Error("немає жодної версії першого рівня");
  const D = prepareOsm(osmData);
  const versions = firstLevel(D, lat, lon, r, opt);
  const res = secondLevel(versions, D, lat, lon, opt);
  res.options = opt;
  return res;
}

const api = { DEFAULTS, runModel, parseCenter, buildAutoQuery, distOSM, PLACE_EXTRA, CHOICES,
  // для перевірок
  prepareOsm, AUTO_VERSIONS, generateConfigs, runConfig, addrKey, voteSet, weightedVoteSet, makeRng };
if (typeof module !== "undefined" && module.exports) module.exports = api;
else root.AddrModel = api;
})(typeof window !== "undefined" ? window : globalThis);
