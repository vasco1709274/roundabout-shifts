import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROFILE, TEAMS } from "../site/lib/data.js";
import { findExchanges, verifyCycle, transferProblem, validatePerson, restConflict, toICS } from "../site/lib/solver.js";
import { makeZip, crc32 } from "../site/lib/zip.js";

const offers = () => TEAMS.flatMap(t => t.offers.map(o => ({ ...o, team: t.name })));

test("default scenario has circular exchanges and no direct swap", () => {
  const r = findExchanges(DEFAULT_PROFILE, offers());
  assert.equal(r.directCount, 0);
  assert.equal(r.circularCount, 3);
  assert.deepEqual(r.exchanges[0].participants, ["you", "ana", "bruno"]);
  for (const e of r.exchanges) {
    assert.equal(verifyCycle(e.people).ok, true);
    assert.deepEqual(e.transfers.map(t => t.to).sort(), e.transfers.map(t => t.from).sort());
  }
});

test("finds a direct swap when one exists", () => {
  const r = findExchanges({ ...DEFAULT_PROFILE, accepts: ["sat-early"] }, offers());
  assert.equal(r.directCount, 1);
  assert.deepEqual(r.exchanges[0].participants, ["you", "ines"]);
});

test("rejects role mismatches and insufficient rest", () => {
  const all = offers();
  assert.match(transferProblem(DEFAULT_PROFILE, all.find(p => p.id === "carla")), /care assistant/);
  assert.match(transferProblem(DEFAULT_PROFILE, all.find(p => p.id === "diego")), /rest|overlap/);
  assert.equal(restConflict("mon-night", "tue-late"), "only 8 h rest");
  assert.equal(restConflict("mon-early", "tue-early"), null);
  assert.equal(restConflict("mon-early", "mon-early"), "overlaps");
});

test("respects locked participants and maximum cycle size", () => {
  const r = findExchanges(DEFAULT_PROFILE, offers(), { locked: ["ana"] });
  assert.ok(r.exchanges.every(e => !e.participants.includes("ana")));
  assert.equal(findExchanges(DEFAULT_PROFILE, offers(), { locked: ["you"] }).exchanges.length, 0);
  assert.equal(findExchanges(DEFAULT_PROFILE, offers(), { maxSize: 2 }).exchanges.length, 0);
});

test("sorting options are deterministic", () => {
  const shortest = findExchanges(DEFAULT_PROFILE, offers(), { sort: "shortest" });
  assert.deepEqual(shortest.exchanges.map(e => e.size), [3, 3, 4]);
  const mine = findExchanges(DEFAULT_PROFILE, offers(), { sort: "mine" });
  assert.equal(mine.exchanges[0].transfers[0].preference, 1);
  assert.deepEqual(findExchanges(DEFAULT_PROFILE, offers()), findExchanges(DEFAULT_PROFILE, offers()));
});

test("ignores malformed and duplicate peer offers", () => {
  const r = findExchanges(DEFAULT_PROFILE, [...offers(), { id: "bad" }, offers()[0]]);
  assert.equal(r.invalid.length, 2);
  assert.equal(r.participantCount, 13);
  assert.throws(() => validatePerson({ ...DEFAULT_PROFILE, role: "__proto__" }));
  assert.throws(() => validatePerson({ ...DEFAULT_PROFILE, shift: "mon-evening" }));
});

test("verification rejects a broken cycle", () => {
  const all = offers();
  assert.equal(verifyCycle([DEFAULT_PROFILE, all[0]]).ok, false);
  assert.equal(verifyCycle([DEFAULT_PROFILE]).ok, false);
  assert.equal(verifyCycle([DEFAULT_PROFILE, all[0], all[0]]).ok, false);
});

test("search limit is reported", () => {
  const r = findExchanges(DEFAULT_PROFILE, offers(), { maxSteps: 1 });
  assert.equal(r.truncated, true);
});

test("calendar export handles overnight shifts and escapes text", () => {
  const ics = toICS({
    receipt: "abc", createdAt: "2027-01-10T10:00:00Z",
    transfers: [{ to: "sun-night", team: "Care; North, Wing" }],
  });
  assert.match(ics, /DTSTART:20270124T230000/);
  assert.match(ics, /DTEND:20270125T070000/);
  assert.ok(ics.includes("Care\\; North\\, Wing"));
  assert.match(ics, /STATUS:TENTATIVE/);
});

test("zip writer creates a valid archive", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const z = makeZip({ "a.txt": "hello", "b/c.txt": "world" });
  const v = new DataView(z.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(v.getUint16(z.length - 12, true), 2);
});
