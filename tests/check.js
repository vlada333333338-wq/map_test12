// Перевірка моделі без браузера й інтернету: node tests/check.js
const assert = require("assert");
const M = require("../js/model.js");
const { fakeOsm } = require("./fake-osm.js");

const [lat, lon, r] = [49.444, 32.059, 500];
const osm = fakeOsm(lat, lon, "check");

const a = M.runModel(osm, lat, lon, r);
const b = M.runModel(osm, lat, lon, r);
assert.strictEqual(a.nVersions, 110, "10 програм + 100 згенерованих версій");
assert.deepStrictEqual(a.addresses, b.addresses, "те саме зерно → той самий результат");

const acc = a.addresses.filter((x) => x.accepted);
assert.strictEqual(acc.length, a.count);
assert.ok(acc.every((x) => x.lat != null && x.dist <= r), "усі адреси результату мають координати й лежать у колі");
assert.ok(a.addresses.filter((x) => !x.accepted).every((x) => x.support < 0.5 + 1e-9), "відкинуті адреси мають менше половини голосів");
assert.ok(a.count >= a.min * 0.8 && a.count <= a.max, "результат у межах розкиду версій");

const strict = M.runModel(osm, lat, lon, r, { k: 90 });
const loose = M.runModel(osm, lat, lon, r, { k: 10 });
assert.ok(strict.count <= a.count && a.count <= loose.count, "вищий поріг → менше адрес");

const progs = M.runModel(osm, lat, lon, r, { n: 0 });
assert.strictEqual(progs.nVersions, 10);
const other = M.runModel(osm, lat, lon, r, { seed: "інше" });
assert.notDeepStrictEqual(other.counts, a.counts, "інше зерно → інші згенеровані версії");

console.log(`OK: модель ${a.count} адрес з ${a.nVersions} версій (версії: ${a.min}…${a.max}, медіана ${a.median}); поріг 90% → ${strict.count}, 10% → ${loose.count}; лише 10 програм → ${progs.count}`);
