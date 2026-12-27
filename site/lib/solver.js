// Roundabout exchange solver. Pure, deterministic, and usable in browsers and Node.

export const DAYS = [
  { id: "mon", label: "Mon", date: "2027-01-18" },
  { id: "tue", label: "Tue", date: "2027-01-19" },
  { id: "wed", label: "Wed", date: "2027-01-20" },
  { id: "thu", label: "Thu", date: "2027-01-21" },
  { id: "fri", label: "Fri", date: "2027-01-22" },
  { id: "sat", label: "Sat", date: "2027-01-23" },
  { id: "sun", label: "Sun", date: "2027-01-24" },
];
export const SLOTS = {
  early: { label: "Early", start: 7, end: 15 },
  late: { label: "Late", start: 15, end: 23 },
  night: { label: "Night", start: 23, end: 31 },
};
export const ROLES = {
  care: "Care assistant",
  driver: "Driver",
  cook: "Cook",
};
export const MIN_REST_HOURS = 11;
export const ALL_SHIFTS = DAYS.flatMap(d => Object.keys(SLOTS).map(s => d.id + "-" + s));

export function validShift(shift) {
  return typeof shift === "string" && ALL_SHIFTS.includes(shift);
}

export function formatShift(shift, long = false) {
  if (!validShift(shift)) return "Unknown shift";
  const [day, slot] = shift.split("-");
  const d = DAYS.find(x => x.id === day);
  const s = SLOTS[slot];
  const date = Number(d.date.slice(-2));
  const end = String(s.end % 24).padStart(2, "0") + ":00";
  const start = String(s.start).padStart(2, "0") + ":00";
  return long ? `${d.label} ${date} Jan, ${start}–${end}` : `${d.label} ${s.label.toLowerCase()}`;
}

export function interval(shift) {
  if (!validShift(shift)) throw new Error("Invalid shift: " + shift);
  const [day, slot] = shift.split("-");
  const i = DAYS.findIndex(d => d.id === day);
  return [i * 24 + SLOTS[slot].start, i * 24 + SLOTS[slot].end];
}

export function restConflict(a, b) {
  const [a1, a2] = interval(a);
  const [b1, b2] = interval(b);
  if (a1 < b2 && b1 < a2) return "overlaps";
  const gap = a2 <= b1 ? b1 - a2 : a1 - b2;
  return gap < MIN_REST_HOURS ? `only ${gap} h rest` : null;
}

function cleanText(v, max = 60) {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
}

export function validatePerson(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Participant must be an object.");
  const id = cleanText(p.id, 80);
  const name = cleanText(p.name, 40);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Participant has an invalid id.");
  if (!name) throw new Error("Participant needs a name.");
  if (!Object.hasOwn(ROLES, p.role)) throw new Error(`${name}: unknown role.`);
  if (!validShift(p.shift)) throw new Error(`${name}: invalid shift.`);
  if (!Array.isArray(p.accepts) || p.accepts.length > ALL_SHIFTS.length || !p.accepts.every(validShift))
    throw new Error(`${name}: invalid accepted shifts.`);
  const fixed = p.fixed ?? [];
  if (!Array.isArray(fixed) || fixed.length > 10 || !fixed.every(validShift))
    throw new Error(`${name}: invalid fixed shifts.`);
  return {
    id, name, role: p.role, shift: p.shift,
    accepts: [...new Set(p.accepts)],
    fixed: [...new Set(fixed)],
    team: cleanText(p.team, 60) || "Local team",
  };
}

/** Why `receiver` cannot take `giver`'s shift, or null when it can. */
export function transferProblem(receiver, giver) {
  if (receiver.id === giver.id) return "Same participant";
  if (receiver.role !== giver.role)
    return `${receiver.name} is a ${ROLES[receiver.role].toLowerCase()}; this shift needs a ${ROLES[giver.role].toLowerCase()}`;
  if (!receiver.accepts.includes(giver.shift))
    return `${receiver.name} cannot work ${formatShift(giver.shift)}`;
  for (const f of receiver.fixed || []) {
    const c = restConflict(giver.shift, f);
    if (c) return `${receiver.name}: ${formatShift(giver.shift)} ${c === "overlaps" ? "overlaps" : "leaves " + c + " around"} fixed shift ${formatShift(f)}`;
  }
  return null;
}

export function cycleId(ids) {
  return "ring-" + ids.join("--");
}

/** Verify a complete cycle. Each participant takes the next participant's shift. */
export function verifyCycle(people) {
  if (!Array.isArray(people) || people.length < 2) return { ok: false, reason: "An exchange needs at least two people." };
  if (new Set(people.map(p => p.id)).size !== people.length) return { ok: false, reason: "A participant appears more than once." };
  for (let i = 0; i < people.length; i++) {
    const problem = transferProblem(people[i], people[(i + 1) % people.length]);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true };
}

export function findExchanges(userInput, othersInput, options = {}) {
  const user = validatePerson(userInput);
  const maxSize = Math.max(2, Math.min(5, Number.isInteger(options.maxSize) ? options.maxSize : 4));
  const locked = new Set(options.locked || []);
  const people = [user];
  const seen = new Set([user.id]);
  const invalid = [];
  for (const raw of othersInput || []) {
    try {
      const p = validatePerson(raw);
      if (seen.has(p.id)) throw new Error("Duplicate participant id: " + p.id);
      if (locked.has(p.id)) continue;
      if (people.length >= 40) throw new Error("Participant limit reached.");
      seen.add(p.id);
      people.push(p);
    } catch (e) {
      invalid.push(e.message);
    }
  }

  const edges = people.map((a, i) => people.map((b, j) => i !== j && !transferProblem(a, b)));
  const cycles = [];
  let steps = 0;
  const maxSteps = options.maxSteps || 100000;
  let truncated = false;

  function dfs(path) {
    if (steps++ >= maxSteps || cycles.length >= 500) { truncated = true; return; }
    const last = path[path.length - 1];
    if (path.length >= 2 && edges[last][0]) cycles.push(path.map(i => people[i]));
    if (path.length >= maxSize) return;
    for (let j = 1; j < people.length; j++) {
      if (edges[last][j] && !path.includes(j)) {
        path.push(j);
        dfs(path);
        path.pop();
        if (truncated) return;
      }
    }
  }
  if (!locked.has(user.id)) dfs([0]);

  const exchanges = cycles.map(c => {
    const transfers = c.map((p, i) => {
      const giver = c[(i + 1) % c.length];
      return {
        receiver: p.id, receiverName: p.name,
        giver: giver.id, giverName: giver.name,
        from: p.shift, to: giver.shift,
        team: giver.team,
        preference: giver.shift === p.shift ? 1 : p.accepts.indexOf(giver.shift) + 1,
      };
    });
    const ranks = transfers.map(t => t.preference);
    const worst = Math.max(...ranks);
    const average = ranks.reduce((a, b) => a + b, 0) / ranks.length;
    return {
      id: cycleId(c.map(p => p.id)),
      size: c.length,
      participants: c.map(p => p.id),
      people: c,
      transfers,
      worstPreference: worst,
      averagePreference: Math.round(average * 100) / 100,
      teams: [...new Set(c.map(p => p.team))],
    };
  });

  const sort = options.sort || "balanced";
  exchanges.sort((a, b) => {
    if (sort === "shortest" && a.size !== b.size) return a.size - b.size;
    if (sort === "mine" && a.transfers[0].preference !== b.transfers[0].preference)
      return a.transfers[0].preference - b.transfers[0].preference;
    return a.worstPreference - b.worstPreference ||
      a.averagePreference - b.averagePreference ||
      a.size - b.size ||
      a.id.localeCompare(b.id);
  });

  const blocked = people.slice(1).map(p => ({
    id: p.id, name: p.name, team: p.team, shift: p.shift,
    reason: transferProblem(user, p),
  })).filter(x => x.reason);

  return {
    exchanges,
    directCount: exchanges.filter(e => e.size === 2).length,
    circularCount: exchanges.filter(e => e.size > 2).length,
    participantCount: people.length,
    blocked,
    invalid,
    truncated,
  };
}

export async function sha256(text) {
  const data = new TextEncoder().encode(text);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function icsEscape(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Calendar export for the user's proposed shift. Times are floating local times. */
export function toICS(proposal) {
  const t = proposal.transfers[0];
  const [day, slot] = t.to.split("-");
  const d = DAYS.find(x => x.id === day);
  const start = new Date(d.date + "T00:00:00Z");
  const fmt = h => new Date(start.getTime() + h * 3600000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const stamp = new Date(proposal.createdAt).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Roundabout//Shift exchange proposal//EN",
    "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:" + proposal.receipt + "@roundabout.local",
    "DTSTAMP:" + stamp,
    "DTSTART:" + fmt(SLOTS[slot].start),
    "DTEND:" + fmt(SLOTS[slot].end),
    "SUMMARY:" + icsEscape("Proposed shift - " + t.team),
    "DESCRIPTION:" + icsEscape("Draft exchange proposal. Not confirmed by coworkers or a supervisor."),
    "STATUS:TENTATIVE",
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}
