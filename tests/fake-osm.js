// Вигадані дані у форматі відповіді Overpass (out tags geom) для перевірок без інтернету
const { makeRng } = require("../js/model.js");

function fakeOsm(lat, lon, seed = "fake") {
  const rng = makeRng(seed);
  const els = [];
  let id = 1;
  const streets = ["Шевченка", "Хрещатик", "Смілянська", "вулиця Гоголя", "Небесної Сотні", "провулок Тихий", "Лесі Українки"];
  const jitter = (s) => (rng() - 0.5) * s;
  for (let i = 0; i < 600; i++) {
    const la = lat + jitter(0.02), lo = lon + jitter(0.03);
    const street = streets[Math.floor(rng() * streets.length)];
    const tags = { "addr:housenumber": String(1 + Math.floor(rng() * 80)) + (rng() < 0.1 ? "а" : "") };
    const u = rng();
    if (u < 0.7) tags["addr:street"] = street; else if (u < 0.85) tags["addr:place"] = street; else { tags["addr:street"] = street; tags["addr:place"] = "Черкаси"; }
    const c = rng();
    if (c < 0.3) tags["addr:city"] = "Черкаси"; else if (c < 0.35) tags["addr:city"] = "черкаси"; else if (c < 0.4) tags["addr:village"] = "Руська Поляна"; else if (c < 0.42) tags["addr:suburb"] = "Митниця";
    const kind = rng();
    if (kind < 0.25) els.push({ type: "node", id: id++, lat: la, lon: lo, tags });
    else {
      const w = 0.0002 + rng() * 0.0004, pts = [];
      const n = 4 + Math.floor(rng() * 6);
      for (let k = 0; k < n; k++) pts.push({ lat: la + jitter(w), lon: lo + jitter(w) });
      const b = { minlat: Math.min(...pts.map((p) => p.lat)), maxlat: Math.max(...pts.map((p) => p.lat)), minlon: Math.min(...pts.map((p) => p.lon)), maxlon: Math.max(...pts.map((p) => p.lon)) };
      if (kind < 0.95) els.push({ type: "way", id: id++, bounds: b, geometry: pts, tags });
      else els.push({ type: "relation", id: id++, bounds: b, members: [{ type: "way", ref: id++, role: "outer", geometry: pts }], tags });
    }
    // дублікати: та сама адреса поруч або далеко
    if (rng() < 0.08) els.push({ type: "node", id: id++, lat: la + jitter(0.0003), lon: lo + jitter(0.0003), tags: { ...tags } });
    if (rng() < 0.04) els.push({ type: "node", id: id++, lat: la + jitter(0.01), lon: lo + jitter(0.01), tags: { ...tags } });
  }
  for (const [name, dl, dn] of [["Черкаси", 0, 0], ["Руська Поляна", -0.05, -0.04], ["Червона Слобода", 0.03, -0.06]])
    els.push({ type: "node", id: id++, lat: lat + dl, lon: lon + dn, tags: { place: dl ? "village" : "city", name, "name:uk": name } });
  return { elements: els };
}
module.exports = { fakeOsm };
