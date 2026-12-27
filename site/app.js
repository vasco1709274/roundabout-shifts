import { Runtime, openAIModel, checkUrl, validateNetwork } from "./runtime/runtime.js";
import { localPlanner, extractOffers, summarizeSearch } from "./runtime/local-planner.js";
import { DAYS, SLOTS, ROLES, ALL_SHIFTS, formatShift, findExchanges, validatePerson, verifyCycle, sha256, toICS } from "./lib/solver.js";
import { DEFAULT_PROFILE, TEAMS } from "./lib/data.js";
import { peerBundle } from "./lib/networks.js";
import { makeZip } from "./lib/zip.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clone = x => structuredClone(x);
const STORE = "roundabout.v1";

function loadStore() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
const stored = loadStore();
const state = {
  profile: cleanProfile(stored.profile) || clone(DEFAULT_PROFILE),
  proposals: Array.isArray(stored.proposals) ? stored.proposals : [],
  selected: new Set(Array.isArray(stored.selected) ? stored.selected.filter(id => TEAMS.some(t => t.id === id)) : TEAMS.map(t => t.id)),
  custom: Array.isArray(stored.custom) ? stored.custom.filter(c => c && typeof c.url === "string" && typeof c.key === "string") : [],
  colleagues: (Array.isArray(stored.colleagues) ? stored.colleagues : []).map(cleanProfile).filter(Boolean),
  collected: new Map(),
  teamStatus: new Map(),
  result: null,
  active: 0,
  busy: false,
  controller: null,
  draftAccepts: [],
  pubOffers: [
    { name: "Sam", role: "cook", shift: "wed-early", accepts: ["fri-late"] },
    { name: "Alex", role: "cook", shift: "fri-late", accepts: ["wed-early"] },
  ],
};

function cleanProfile(p) {
  if (!p) return null;
  try {
    return { ...validatePerson(p), note: typeof p.note === "string" ? p.note.slice(0, 160) : "" };
  } catch { return null; }
}

function persist() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      profile: state.profile, proposals: state.proposals, selected: [...state.selected],
      custom: state.custom, colleagues: state.colleagues,
    }));
  } catch {
    toast("Browser storage is unavailable. Changes will last only while this page is open.");
  }
}

let toastTimer;
function toast(message) {
  const t = $("toast");
  t.textContent = message;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 3500);
}

function download(name, content, type = "application/json") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let dialogQueue = Promise.resolve();
function decision(info) {
  const show = () => new Promise(resolve => {
    const d = $("decision-dialog");
    $("decision-kind").textContent = info.kind;
    $("decision-title").textContent = info.title;
    $("decision-description").textContent = info.description;
    $("decision-destination").textContent = info.destination || "";
    $("decision-preview").innerHTML = info.preview || "";
    const actions = $("decision-actions");
    actions.replaceChildren();
    let finished = false;
    const finish = value => {
      if (finished) return;
      finished = true;
      d.close();
      resolve(value);
    };
    for (const b of info.buttons) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "button " + (b.primary ? "primary" : "secondary");
      el.textContent = b.label;
      if (b.id) el.id = b.id;
      el.addEventListener("click", () => finish(b.value));
      actions.append(el);
    }
    d.oncancel = e => { e.preventDefault(); finish(false); };
    d.showModal();
  });
  const p = dialogQueue.then(show, show);
  dialogQueue = p.catch(() => {});
  return p;
}

function teamNameFor(url) {
  if (!runtime?.site) return "Team website";
  const links = runtime.site.network.links;
  for (const t of TEAMS) if (links[t.id] === url) return t.name;
  const c = state.custom.find(c => c.url === url);
  return c ? c.name : new URL(url).host;
}

const runtime = new Runtime({
  model: localPlanner(),
  async consent(info) {
    const name = teamNameFor(info.destination);
    const remaining = activePeerUrls().filter(u => u !== info.destination && !runtime.approved.has(new URL("./", u).href));
    const buttons = [
      { label: "Decline", value: false, id: "consent-decline" },
      { label: "Allow this team", value: true, id: "consent-allow" },
    ];
    if (remaining.length && activePeerUrls().includes(info.destination)) {
      buttons.push({ label: "Allow all " + (remaining.length + 1) + " teams", value: { allow: true, alsoAllow: remaining }, primary: true, id: "consent-all" });
    } else buttons[1].primary = true;
    return decision({
      kind: "Connection permission",
      title: "Connect to " + name + "?",
      description: info.purpose + ". Your private note and personal profile will not be sent.",
      destination: info.destination,
      preview: "<div class='request-preview'><strong>Request</strong><p>" + esc(info.request || "Read public agent files") + "</p></div>" +
        (remaining.length && activePeerUrls().includes(info.destination)
          ? "<div class='request-preview'><strong>Other selected teams</strong><ul>" + remaining.map(u => "<li>" + esc(teamNameFor(u)) + " — <span class='break'>" + esc(u) + "</span></li>").join("") + "</ul></div>"
          : "") +
        "<p class='muted small-text'>Permission lasts until you reload the page or revoke it.</p>",
      buttons,
    });
  },
  async confirm(info) {
    let preview = "";
    if (info.preview?.transfers) {
      preview = transferTable(info.preview.transfers);
    } else {
      preview = "<pre class='code-preview small-pre'>" + esc(JSON.stringify(info.arguments || {}, null, 2)) + "</pre>";
    }
    return decision({
      kind: info.kind === "changed" ? "Changed network" : "Confirm change",
      title: info.title,
      description: info.description,
      destination: info.destination,
      preview,
      buttons: [
        { label: "Cancel", value: false, id: "confirm-cancel" },
        { label: info.kind === "changed" ? "Use new version" : "Save draft proposal", value: true, primary: true, id: "confirm-save" },
      ],
    });
  },
  onTrace() { renderTrace(); },
  onPeerResult({ url, text, fingerprint }) {
    const parsed = extractOffers(text);
    if (!parsed) {
      state.teamStatus.set(url, { status: "error", message: "The team did not return a readable list of offers." });
      renderTeams();
      return;
    }
    const teamKey = url;
    const offers = [];
    let rejected = 0;
    for (const raw of parsed.offers.slice(0, 40)) {
      try {
        const p = validatePerson(raw);
        // Namespace ids by source so different teams cannot overwrite each other.
        const builtIn = TEAMS.find(t => runtime.site.network.links[t.id] === url);
        const prefix = builtIn ? "" : "c" + state.custom.findIndex(c => c.url === url) + "_";
        offers.push({ ...p, id: (prefix + p.id).slice(0, 80) });
      } catch { rejected++; }
    }
    state.collected.set(teamKey, { offers, fingerprint });
    state.teamStatus.set(url, { status: "ok", message: offers.length + " offers loaded" + (rejected ? ", " + rejected + " invalid ignored" : "") });
    renderTeams();
  },
});

function activePeerUrls() {
  if (!runtime.site) return [];
  const links = runtime.site.network.links;
  return [
    ...TEAMS.filter(t => state.selected.has(t.id)).map(t => links[t.id]),
    ...state.custom.map(c => c.url),
  ].filter(Boolean);
}

function lockedIds() {
  return state.proposals.flatMap(p => p.participants);
}

function allOffers() {
  return [...[...state.collected.values()].flatMap(c => c.offers), ...state.colleagues];
}

function profileForSolver() {
  const { note, ...p } = state.profile;
  return p;
}

function compute(sort = $("sort").value) {
  return findExchanges(profileForSolver(), allOffers(), { sort, locked: lockedIds(), maxSize: 4 });
}

runtime.registerAction({
  name: "find_cycles",
  effect: "read",
  description: "Compute valid shift exchanges from the team offers received during this run and the user's local profile.",
  parameters: { type: "object", properties: { sort: { type: "string", enum: ["balanced", "shortest", "mine"] } }, additionalProperties: false },
  handler({ sort }) {
    for (const url of activePeerUrls()) {
      if (!state.teamStatus.has(url)) {
        const events = runtime.trace.filter(e => e.destination === url);
        const declined = events.some(e => e.type === "consent" && e.decision === "declined");
        state.teamStatus.set(url, { status: declined ? "declined" : "error", message: declined ? "Connection declined" : "No offers received" });
      }
    }
    const result = compute(sort || $("sort").value);
    state.result = result;
    state.active = 0;
    renderResults(); renderTeams(); renderStats();
    return {
      summary: summarizeSearch(result),
      directCount: result.directCount,
      circularCount: result.circularCount,
      exchanges: result.exchanges.slice(0, 5).map(e => ({ id: e.id, transfers: e.transfers })),
    };
  },
});

function currentExchange(id) {
  const e = state.result?.exchanges.find(x => x.id === id);
  if (!e) throw new Error("This exchange is no longer available. Search again.");
  const people = [profileForSolver(), ...allOffers()];
  const resolved = e.participants.map(pid => people.find(p => p.id === pid));
  if (resolved.some(p => !p)) throw new Error("A participant is no longer available. Search again.");
  const locked = new Set(lockedIds());
  if (resolved.some(p => locked.has(p.id))) throw new Error("A participant is already in a saved proposal.");
  const check = verifyCycle(resolved);
  if (!check.ok) throw new Error("Exchange is no longer valid: " + check.reason);
  return e;
}

runtime.registerAction({
  name: "save_proposal",
  title: "Save this exchange proposal?",
  effect: "write",
  description: "Save a draft proposal in this browser. This does not notify coworkers or change any work roster.",
  parameters: {
    type: "object",
    properties: { exchange_id: { type: "string", minLength: 1, maxLength: 500 } },
    required: ["exchange_id"], additionalProperties: false,
  },
  preview({ exchange_id }) {
    try { return { transfers: currentExchange(exchange_id).transfers }; }
    catch { return null; }
  },
  async handler({ exchange_id }, { requestId }) {
    const e = currentExchange(exchange_id);
    const createdAt = new Date().toISOString();
    const sources = [...state.collected.entries()].map(([url, c]) => ({ url, sha256: c.fingerprint }));
    const content = { exchangeId: e.id, transfers: e.transfers, createdAt, sources };
    const receipt = (await sha256(JSON.stringify(content))).slice(0, 20);
    const proposal = {
      ...content, receipt, requestId, participants: e.participants,
      status: "draft", verified: true,
    };
    const next = [proposal, ...state.proposals];
    try {
      localStorage.setItem(STORE, JSON.stringify({
        profile: state.profile, proposals: next, selected: [...state.selected],
        custom: state.custom, colleagues: state.colleagues,
      }));
    } catch {
      throw new Error("Could not save the proposal because browser storage is unavailable.");
    }
    state.proposals = next;
    state.result = compute();
    state.active = 0;
    renderAll();
    return { message: "Draft proposal saved. You can download it from Proposals.", receipt };
  },
});

runtime.registerAction({
  name: "list_proposals",
  effect: "read",
  description: "List draft proposals saved in this browser.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  handler() {
    const n = state.proposals.length;
    return { message: n ? "You have " + n + " saved draft proposal" + (n === 1 ? "" : "s") + ": " + state.proposals.map(p => p.transfers.map(t => t.receiverName).join(" → ")).join("; ") + "." : "You have no saved proposals yet." };
  },
});

function options(select, values, selected) {
  select.innerHTML = values.map(([v, l]) => "<option value='" + esc(v) + "'" + (v === selected ? " selected" : "") + ">" + esc(l) + "</option>").join("");
}
const shiftOptions = () => ALL_SHIFTS.map(s => [s, formatShift(s, true)]);

function fillProfile() {
  const p = state.profile;
  options($("role"), Object.entries(ROLES), p.role);
  options($("shift"), shiftOptions(), p.shift);
  options($("fixed"), [["", "None"], ...shiftOptions()], p.fixed[0] || "");
  $("note").value = p.note || "";
  state.draftAccepts = [...p.accepts];
  renderAvailability();
}

function renderAvailability() {
  let h = "<span></span>" + DAYS.map(d => "<span class='day'>" + d.label + "</span>").join("");
  for (const [slot, s] of Object.entries(SLOTS)) {
    h += "<span class='slot'>" + s.label + "</span>";
    for (const d of DAYS) {
      const key = d.id + "-" + slot;
      const i = state.draftAccepts.indexOf(key);
      h += "<button type='button' class='avail " + (i >= 0 ? "on" : "") + "' data-shift='" + key + "' aria-pressed='" + (i >= 0) + "' aria-label='" + esc(formatShift(key, true)) + "' title='" + esc(formatShift(key, true)) + "'>" + (i >= 0 ? i + 1 : "") + "</button>";
    }
  }
  $("availability").innerHTML = h;
}

function readProfileForm() {
  const fixed = $("fixed").value;
  return {
    ...validatePerson({
      ...state.profile,
      role: $("role").value,
      shift: $("shift").value,
      accepts: state.draftAccepts,
      fixed: fixed ? [fixed] : [],
    }),
    note: $("note").value.trim(),
  };
}

function applyProfile(silent = false) {
  const next = readProfileForm();
  const changed = JSON.stringify(next) !== JSON.stringify(state.profile);
  state.profile = next;
  if (changed) {
    state.result = null;
    renderResults(); renderStats();
  }
  persist();
  if (!silent) toast("Your shift details are updated.");
}

function renderTeams() {
  const links = runtime.site?.network.links || {};
  $("teams").innerHTML = TEAMS.map(t => {
    const url = links[t.id];
    const st = state.teamStatus.get(url);
    return "<div class='team " + (state.selected.has(t.id) ? "selected" : "") + "' style='--team:" + t.color + "'>" +
      "<label class='team-check'><input type='checkbox' data-team='" + t.id + "'" + (state.selected.has(t.id) ? " checked" : "") + (state.busy ? " disabled" : "") + "><span class='team-dot'></span><strong>" + esc(t.short) + "</strong></label>" +
      "<div class='team-meta'><span class='status " + esc(st?.status || "") + "'>" + esc(st?.message || t.offers.length + " published offers") + "</span>" +
      "<a href='" + esc(url ? new URL("./", url).href : "./teams/" + t.id + "/") + "' target='_blank' rel='noopener' aria-label='Open " + esc(t.name) + "'>Visit ↗</a></div></div>";
  }).join("");
  const extras = [
    ...state.custom.map((c, i) => "<div class='extra'><span>Connected team: " + esc(c.name) + "</span><button class='link' data-remove-custom='" + i + "'>Remove</button></div>"),
    ...state.colleagues.map((c, i) => "<div class='extra'><span>Local colleague: " + esc(c.name) + " · " + esc(formatShift(c.shift)) + "</span><button class='link' data-remove-col='" + i + "'>Remove</button></div>"),
  ];
  $("extras").innerHTML = extras.join("");
}

function teamColor(team) {
  return TEAMS.find(t => t.name === team)?.color || (team === "Your team" ? "#173f35" : "#8a6d3b");
}

function ringSVG(e) {
  const n = e.people.length;
  const w = 520, h = 250, cx = w / 2, cy = h / 2;
  const pts = e.people.map((p, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI / n);
    return { x: cx + Math.cos(angle) * (n === 2 ? 0 : 145), y: cy + Math.sin(angle) * 83 };
  });
  if (n === 2) { pts[0] = { x: 130, y: cy }; pts[1] = { x: 390, y: cy }; }
  let arrows = "";
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    // Arrow shows who gives a shift to whom: receiver i takes giver i+1's shift.
    const from = b, to = a;
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const sx = from.x + ux * 38, sy = from.y + uy * 30;
    const ex = to.x - ux * 42, ey = to.y - uy * 33;
    const mx = (sx + ex) / 2, my = (sy + ey) / 2;
    const bend = n === 2 ? 45 : 18;
    const qx = mx + (mx - cx) * 0.12 - uy * (n === 2 ? bend : 0);
    const qy = my + (my - cy) * 0.12 + ux * (n === 2 ? bend : 0);
    arrows += "<path d='M" + sx.toFixed(1) + "," + sy.toFixed(1) + " Q" + qx.toFixed(1) + "," + qy.toFixed(1) + " " + ex.toFixed(1) + "," + ey.toFixed(1) + "' fill='none' stroke='#8b9d91' stroke-width='2' marker-end='url(#arrow)'/>";
  }
  const nodes = e.people.map((p, i) => {
    const { x, y } = pts[i];
    const color = teamColor(p.team);
    return "<g><circle cx='" + x + "' cy='" + y + "' r='27' fill='" + color + "'/><text x='" + x + "' y='" + (y + 5) + "' text-anchor='middle' fill='white' font-size='16' font-weight='700'>" + esc(p.name.slice(0, 1)) + "</text>" +
      "<text x='" + x + "' y='" + (y + 43) + "' text-anchor='middle' fill='#20352d' font-size='13' font-weight='650' class='svg-label'>" + esc(p.name) + "</text></g>";
  }).join("");
  return "<svg class='ring' viewBox='0 0 " + w + " " + (h + 12) + "' role='img' aria-label='" + esc("Exchange between " + e.people.map(p => p.name).join(", ")) + "'><defs><marker id='arrow' viewBox='0 0 10 10' refX='8' refY='5' markerWidth='7' markerHeight='7' orient='auto-start-reverse'><path d='M 0 0 L 10 5 L 0 10 z' fill='#8b9d91'/></marker></defs>" + arrows + nodes + "</svg>";
}

function transferTable(transfers) {
  return "<div class='table-wrap'><table class='transfers'><thead><tr><th>Person</th><th>Gives away</th><th>Takes over</th><th>Choice</th></tr></thead><tbody>" +
    transfers.map(t => "<tr><td><strong>" + esc(t.receiverName) + "</strong></td><td>" + esc(formatShift(t.from)) + "</td><td><strong>" + esc(formatShift(t.to)) + "</strong><small>" + esc(t.team) + "</small></td><td><span class='choice'>#" + esc(t.preference) + "</span></td></tr>").join("") +
    "</tbody></table></div>";
}

function renderResults() {
  const r = state.result;
  if (!r) {
    $("result-count").textContent = "";
    $("results").innerHTML = "<div class='empty'><div class='empty-ring' aria-hidden='true'>↻</div><h3>Your next shift could be a circle away</h3><p>Choose the teams to ask, then find an exchange. Roundabout checks roles, availability, and at least 11 hours of rest around fixed shifts.</p></div>";
    return;
  }
  $("result-count").textContent = r.exchanges.length + " valid";
  if (!r.exchanges.length) {
    $("results").innerHTML = "<div class='empty'><h3>No valid exchange found</h3><p>" +
      (lockedIds().includes("you") ? "You already have a saved proposal. Remove it from Proposals to search for another exchange." : "Try selecting more shifts you can work, or connect another team.") +
      "</p></div>" + blockedHTML(r);
    bindBlocked();
    return;
  }
  const e = r.exchanges[Math.min(state.active, r.exchanges.length - 1)];
  const tabs = r.exchanges.slice(0, 6).map((x, i) => "<button class='option " + (i === state.active ? "active" : "") + "' data-option='" + i + "'>Option " + (i + 1) + " <span>" + x.size + " people</span></button>").join("");
  $("results").innerHTML =
    "<div class='result-summary'><strong>" + (r.directCount === 0 ? "No direct swap available." : r.directCount + " direct swap" + (r.directCount === 1 ? "" : "s") + " available.") + "</strong> " +
    r.circularCount + " circular exchange" + (r.circularCount === 1 ? "" : "s") + " found across " + r.participantCount + " people.</div>" +
    "<div class='options'>" + tabs + "</div>" +
    ringSVG(e) +
    "<p class='diagram-caption'>Arrows follow each shift from the person giving it to the person taking it.</p>" +
    transferTable(e.transfers) +
    "<div class='checks'><span>✓ Same role for every handover</span><span>✓ Everyone accepts their new shift</span><span>✓ Rest periods checked</span><span>✓ All " + e.size + " shifts covered</span></div>" +
    (r.truncated ? "<p class='notice'>The search reached its limit; these are the exchanges found so far.</p>" : "") +
    "<button id='save-exchange' class='button primary full' data-save='" + esc(e.id) + "'" + (state.busy ? " disabled" : "") + ">Save this draft proposal</button>" +
    blockedHTML(r);
}

function blockedHTML(r) {
  if (!r.blocked.length) return "";
  return "<details class='blocked'><summary>Why you can’t take " + r.blocked.length + " other shift" + (r.blocked.length === 1 ? "" : "s") + "</summary><ul>" +
    r.blocked.map(b => "<li><strong>" + esc(b.name) + "</strong> · " + esc(formatShift(b.shift)) + "<span>" + esc(b.reason) + "</span></li>").join("") + "</ul></details>";
}
function bindBlocked() {}

function renderStats() {
  const r = state.result;
  $("mini-stats").innerHTML =
    "<div><strong>" + (r ? r.directCount : "—") + "</strong><span>Direct swaps</span></div>" +
    "<div><strong>" + (r ? r.circularCount : "—") + "</strong><span>Circular exchanges</span></div>" +
    "<div><strong>" + state.proposals.length + "</strong><span>Saved drafts</span></div>";
}

function describeTrace(e) {
  switch (e.type) {
    case "loaded": return "Loaded " + e.network;
    case "run": return "Started with " + e.model;
    case "agent": return e.agent.replaceAll("_", " ");
    case "call": return e.agent.replaceAll("_", " ") + " → " + e.tool.replace(/^website_/, "").replaceAll("_", " ");
    case "consent": return (e.decision === "allowed" ? "Allowed " : "Declined ") + safeTeam(e.destination);
    case "peer_loaded": return "Verified " + safeTeam(e.destination);
    case "peer_call": return "Asked " + safeTeam(e.destination) + " · " + e.privateFields.length + " private fields shared";
    case "action": return e.action.replace(/^website_/, "").replaceAll("_", " ") + " completed";
    case "confirmation": return (e.decision === "allowed" ? "Confirmed " : "Cancelled ") + e.action.replace(/^website_/, "").replaceAll("_", " ");
    case "error": return e.message;
    case "complete": return "Finished";
    case "consent_reset": return "Connection permissions revoked";
    case "denied": return "Blocked " + e.destination;
    case "changed": return "Changed network detected";
    case "unavailable": return e.tool + ": " + e.reason;
    default: return e.type;
  }
}
function safeTeam(url) { try { return teamNameFor(url); } catch { return url; } }

function renderTrace() {
  const visible = runtime.trace.filter(e => !["agent", "run"].includes(e.type));
  $("mini-trace").innerHTML = visible.slice(-7).reverse().map(e => "<li class='" + (e.type === "error" ? "bad" : "") + "'><span class='trace-dot'></span>" + esc(describeTrace(e)) + "</li>").join("") || "<li class='muted'>No activity yet.</li>";
  $("trace-table").innerHTML = runtime.trace.slice().reverse().map(e => {
    const { index, time, type, ...rest } = e;
    return "<tr><td>" + index + "</td><td><strong>" + esc(type) + "</strong></td><td>" + esc(describeTrace(e)) + "<small class='trace-detail'>" + esc(JSON.stringify(rest)) + "</small></td></tr>";
  }).join("");
}

function renderAgentMap() {
  if (!runtime.site) return;
  $("agent-map").innerHTML = "<div class='map-root'>coordinator</div><div class='map-line'></div><div class='map-children'><span>matching</span><span>proposals</span></div><div class='map-line'></div><div class='map-children peers'>" +
    TEAMS.map(t => "<span style='--team:" + t.color + "' class='" + (state.selected.has(t.id) ? "" : "off") + "'>" + esc(t.short) + "</span>").join("") + "</div>";
}

function addChat(role, text) {
  const el = document.createElement("div");
  el.className = "message " + role;
  el.textContent = text;
  $("chat").append(el);
  $("chat").scrollTop = $("chat").scrollHeight;
  return el;
}

function setBusy(b) {
  state.busy = b;
  $("find").disabled = b;
  $("find").classList.toggle("hidden", b);
  $("cancel-run").classList.toggle("hidden", !b);
  $("chat-form").querySelector("button").disabled = b;
  document.querySelectorAll("#profile-form input, #profile-form select, #profile-form button").forEach(el => el.disabled = b);
  renderTeams();
  const save = $("save-exchange");
  if (save) save.disabled = b;
}

function configureMatching() {
  const net = runtime.site.network;
  const matching = net.agents.get("matching_agent");
  for (const c of state.custom) {
    net.links[c.key] = c.url;
    runtime.allowUserPeer(c.url);
  }
  matching.tools = [
    ...TEAMS.filter(t => state.selected.has(t.id)).map(t => net.links[t.id]),
    ...state.custom.map(c => c.key),
    "website_find_cycles",
  ];
}

async function execute(input) {
  if (state.busy) return;
  if (!runtime.site) { toast("The agent network is still loading."); return; }
  try { applyProfile(true); } catch (e) { toast(e.message); return; }
  const saving = /^save\s+/i.test(input);
  const listing = /\b(saved|my proposals|list proposals|show proposals)\b/i.test(input);
  const search = !saving && !listing && !/\b(help|what can you do|how does this work)\b/i.test(input);
  if (search) {
    state.collected.clear();
    state.teamStatus.clear();
    state.result = null;
    renderResults(); renderStats();
  }
  configureMatching();
  runtime.secrets = new Set([state.profile.note, $("api-key").value].filter(Boolean));
  addChat("user", saving ? "Save the selected exchange as a draft proposal." : input);
  setBusy(true);
  state.controller = new AbortController();
  try {
    const result = await runtime.run(input, {
      signal: state.controller.signal,
      protectedValues: state.profile.note ? [state.profile.note] : [],
    });
    addChat("agent", result.text || "The agents finished without a message.");
  } catch (e) {
    addChat("agent error-message", e.message);
    toast(e.message);
  } finally {
    state.controller = null;
    setBusy(false);
    renderAll();
  }
}

function renderProposals() {
  $("proposal-count").textContent = state.proposals.length;
  if (!state.proposals.length) {
    $("proposal-list").innerHTML = "<div class='card empty'><h3>No proposals yet</h3><p>Find an exchange and save it here as a draft.</p><button class='button primary' data-view='exchange'>Find an exchange</button></div>";
    return;
  }
  $("proposal-list").innerHTML = state.proposals.map((p, i) =>
    "<article class='card proposal'><div class='card-head'><div><span class='draft'>Draft</span><h2>" + esc(p.transfers.map(t => t.receiverName).join(" → ")) + " → You</h2></div><span class='muted small-text'>" + esc(new Date(p.createdAt).toLocaleString()) + "</span></div>" +
    transferTable(p.transfers) +
    "<p class='muted small-text'>Receipt " + esc(p.receipt) + " · Participants are excluded from new searches until this draft is removed.</p>" +
    "<div class='button-row'><button class='button primary' data-download='" + i + "'>Download proposal</button><button class='button secondary' data-calendar='" + i + "'>Add to calendar</button><button class='button secondary' data-copy='" + i + "'>Copy summary</button><button class='button danger' data-delete='" + i + "'>Remove draft</button></div></article>"
  ).join("");
}

function proposalText(p) {
  return "Roundabout — draft shift exchange proposal\nWeek of 18 January 2027\n\n" +
    p.transfers.map(t => t.receiverName + ": " + formatShift(t.from, true) + " → " + formatShift(t.to, true) + " (" + t.team + ")").join("\n") +
    "\n\nDraft only. Requires agreement from every participant and the supervisor.\nReceipt: " + p.receipt + "\n";
}

function showView(name) {
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("hidden", v.id !== "view-" + name));
  document.querySelectorAll(".nav").forEach(n => n.classList.toggle("active", n.dataset.view === name));
  if (name === "publish") renderPublisher();
  if (name === "proposals") renderProposals();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function slug(s) {
  return (s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "custom_team");
}

function publisherTeam() {
  const name = $("pub-name").value.trim();
  if (!name) throw new Error("Enter a team name.");
  if (!state.pubOffers.length) throw new Error("Add at least one participant.");
  const id = slug(name);
  const offers = state.pubOffers.map((o, i) => validatePerson({ ...o, id: id + "_" + (i + 1), team: name, fixed: [] }));
  return { id, name, offers };
}

function renderPublisher() {
  $("pub-offers").innerHTML = state.pubOffers.map((o, i) =>
    "<div class='pub-row'><div class='form-grid'>" +
    "<label>Nickname<input data-pub='" + i + "' data-field='name' maxlength='40' value='" + esc(o.name) + "' required></label>" +
    "<label>Role<select data-pub='" + i + "' data-field='role'>" + Object.entries(ROLES).map(([v, l]) => "<option value='" + v + "'" + (o.role === v ? " selected" : "") + ">" + l + "</option>").join("") + "</select></label>" +
    "<label>Current shift<select data-pub='" + i + "' data-field='shift'>" + shiftOptions().map(([v, l]) => "<option value='" + v + "'" + (o.shift === v ? " selected" : "") + ">" + l + "</option>").join("") + "</select></label>" +
    "<label>Accepted shifts<input data-pub='" + i + "' data-field='accepts' value='" + esc(o.accepts.join("|")) + "' placeholder='mon-early|tue-late' required></label>" +
    "</div><button type='button' class='link' data-pub-remove='" + i + "'>Remove participant</button></div>"
  ).join("");
  updatePubPreview();
}

function updatePubPreview() {
  try {
    const b = peerBundle(publisherTeam());
    $("pub-preview").textContent = JSON.stringify({ "agent-manifest.json": b.manifest, [b.name + ".network.json"]: b.network }, null, 2);
  } catch (e) {
    $("pub-preview").textContent = e.message;
  }
}

async function exportTeam() {
  const team = publisherTeam();
  const b = peerBundle(team);
  const networkText = JSON.stringify(b.network, null, 2) + "\n";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(networkText));
  b.manifest.networks[0].integrity = "sha256-" + btoa(String.fromCharCode(...new Uint8Array(digest)));
  const files = {
    "agent-manifest.json": JSON.stringify(b.manifest, null, 2) + "\n",
    [b.name + ".network.json"]: networkText,
    "links.json": JSON.stringify(b.links, null, 2) + "\n",
  };
  for (const f of ["runtime/runtime.js", "runtime/local-planner.js", "lib/solver.js", "styles.css", "favicon.svg"]) {
    const res = await fetch(new URL(f, location.href));
    if (!res.ok) throw new Error("Could not package " + f);
    files[f] = await res.text();
  }
  const rows = team.offers.map(o => "<tr><td>" + esc(o.name) + "</td><td>" + esc(ROLES[o.role]) + "</td><td>" + esc(formatShift(o.shift, true)) + "</td><td>" + esc(o.accepts.map(a => formatShift(a)).join(", ")) + "</td></tr>").join("");
  files["index.html"] = "<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + esc(team.name) + "</title><link rel='stylesheet' href='./styles.css'><link rel='icon' href='./favicon.svg'></head><body><header class='topbar'><span class='brand'><span class='logo'>↻</span> " + esc(team.name) + "</span></header><main><section class='page-head'><p class='eyebrow'>Published shift offers</p><h1>" + esc(team.name) + "</h1><p class='lede'>Connect this team to Roundabout using the network address below.</p></section><section class='card'><p><code id='network-url'></code></p><button id='run-team' class='button primary'>Ask this team's agent</button><pre id='team-output' class='code-preview'></pre><div class='table-wrap'><table><thead><tr><th>Person</th><th>Role</th><th>Shift</th><th>Can work</th></tr></thead><tbody>" + rows + "</tbody></table></div></section></main><script type='module' src='./team.js'></script></body></html>";
  files["team.js"] = "import {Runtime} from './runtime/runtime.js';\nimport {localPlanner} from './runtime/local-planner.js';\nconst base=new URL('./',location.href).href;\nconst name=" + JSON.stringify(b.name) + ";\ndocument.getElementById('network-url').textContent=new URL(name,base).href;\ndocument.getElementById('run-team').addEventListener('click',async()=>{const out=document.getElementById('team-output');try{const r=new Runtime({model:localPlanner()});await r.init(base,name);out.textContent=(await r.run('Return published offers')).text;}catch(e){out.textContent=e.message;}});\n";
  files["README.txt"] = "Upload all files in this archive to a static HTTPS host with CORS enabled.\nThen add https://YOUR-HOST/PATH/" + b.name + " to Roundabout under Connect another team.\n";
  download(team.id + "-agentic-site.zip", makeZip(files), "application/zip");
}

export function parseCSV(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) throw new Error("The CSV file is empty.");
  if (lines[0].trim().toLowerCase() !== "name,role,shift,accepts") throw new Error("CSV header must be name,role,shift,accepts");
  if (lines.length > 31) throw new Error("Import at most 30 participants.");
  return lines.slice(1).map((line, i) => {
    const cols = line.split(",").map(c => c.trim());
    if (cols.length !== 4) throw new Error("CSV line " + (i + 2) + " must have four columns.");
    const p = validatePerson({ id: "import_" + i, name: cols[0], role: cols[1], shift: cols[2], accepts: cols[3].split("|").map(s => s.trim()).filter(Boolean) });
    return { name: p.name, role: p.role, shift: p.shift, accepts: p.accepts };
  });
}

function renderAll() {
  renderTeams(); renderResults(); renderStats(); renderProposals(); renderAgentMap();
}

document.addEventListener("click", async e => {
  const t = e.target.closest("button, [data-view]");
  if (!t) return;
  try {
    if (t.dataset.view) { showView(t.dataset.view); return; }
    if (t.dataset.shift) {
      const s = t.dataset.shift;
      const i = state.draftAccepts.indexOf(s);
      if (i >= 0) state.draftAccepts.splice(i, 1); else state.draftAccepts.push(s);
      renderAvailability();
      return;
    }
    if (t.dataset.option != null) { state.active = Number(t.dataset.option); renderResults(); return; }
    if (t.dataset.save) { await execute("save " + t.dataset.save); if (state.proposals.some(p => p.exchangeId === t.dataset.save)) showView("proposals"); return; }
    if (t.dataset.prompt) { showView("exchange"); await execute(t.dataset.prompt); return; }
    if (t.dataset.download != null) {
      const p = state.proposals[Number(t.dataset.download)];
      download("roundabout-" + p.receipt + ".txt", proposalText(p), "text/plain"); return;
    }
    if (t.dataset.calendar != null) {
      const p = state.proposals[Number(t.dataset.calendar)];
      download("roundabout-" + p.receipt + ".ics", toICS(p), "text/calendar"); return;
    }
    if (t.dataset.copy != null) {
      await navigator.clipboard.writeText(proposalText(state.proposals[Number(t.dataset.copy)]));
      toast("Proposal copied."); return;
    }
    if (t.dataset.delete != null) {
      if (state.busy) return;
      state.proposals.splice(Number(t.dataset.delete), 1);
      state.result = null; persist(); renderAll(); toast("Draft removed."); return;
    }
    if (t.dataset.removeCustom != null || t.dataset.removeCol != null) {
      if (state.busy) return;
      if (t.dataset.removeCustom != null) state.custom.splice(Number(t.dataset.removeCustom), 1);
      else state.colleagues.splice(Number(t.dataset.removeCol), 1);
      state.result = null; persist(); renderAll(); return;
    }
    if (t.dataset.pubRemove != null) {
      state.pubOffers.splice(Number(t.dataset.pubRemove), 1); renderPublisher();
    }
  } catch (err) { toast(err.message); }
});

$("teams").addEventListener("change", e => {
  const id = e.target.dataset.team;
  if (!id || state.busy) return;
  if (e.target.checked) state.selected.add(id); else state.selected.delete(id);
  state.result = null; persist(); renderAll();
});
$("profile-form").addEventListener("submit", e => {
  e.preventDefault();
  try { applyProfile(); } catch (err) { toast(err.message); }
});
$("reset-profile").addEventListener("click", () => {
  if (state.busy) return;
  state.profile = clone(DEFAULT_PROFILE);
  state.result = null;
  fillProfile(); persist(); renderAll();
});
$("find").addEventListener("click", () => {
  const sort = $("sort").value;
  execute(sort === "shortest" ? "Find the shortest exchange" : sort === "mine" ? "Find the exchange best for me" : "Find me a shift exchange");
});
$("sort").addEventListener("change", () => {
  if (state.result && !state.busy) { state.result = compute(); state.active = 0; renderResults(); }
});
$("cancel-run").addEventListener("click", () => {
  state.controller?.abort();
  const d = $("decision-dialog");
  if (d.open) d.dispatchEvent(new Event("cancel", { cancelable: true }));
});
$("chat-form").addEventListener("submit", e => {
  e.preventDefault();
  const input = $("chat-input").value.trim();
  if (!input || state.busy) return;
  $("chat-input").value = "";
  execute(input);
});

$("custom-peer-form").addEventListener("submit", e => {
  e.preventDefault();
  try {
    if (state.busy) throw new Error("Wait for the current request to finish.");
    const u = checkUrl($("custom-peer-url").value.trim());
    if (u.search || u.hash) throw new Error("Use a network URL without a query or fragment.");
    if (state.custom.length >= 5) throw new Error("You can connect up to five additional teams.");
    if (activePeerUrls().includes(u.href) || state.custom.some(c => c.url === u.href)) throw new Error("This team is already connected.");
    const key = "custom_" + crypto.randomUUID().slice(0, 8);
    state.custom.push({ key, url: u.href, name: u.pathname.split("/").pop() || u.host });
    state.result = null; persist(); renderAll();
    $("custom-peer-url").value = "";
    toast("Team added. Roundabout will ask permission before contacting it.");
  } catch (err) { toast(err.message); }
});

options($("col-role"), Object.entries(ROLES), "care");
options($("col-shift"), shiftOptions(), "wed-late");
options($("col-accepts"), shiftOptions(), "mon-early");
$("colleague-form").addEventListener("submit", e => {
  e.preventDefault();
  try {
    if (state.busy) return;
    const p = validatePerson({
      id: "local_" + crypto.randomUUID().slice(0, 8),
      name: $("col-name").value, role: $("col-role").value,
      shift: $("col-shift").value, accepts: [$("col-accepts").value], team: "Local colleagues",
    });
    state.colleagues.push(p);
    state.result = null; persist(); renderAll();
    $("col-name").value = "";
    toast("Colleague added locally.");
  } catch (err) { toast(err.message); }
});

$("pub-offers").addEventListener("input", e => {
  const i = e.target.dataset.pub;
  if (i == null) return;
  const f = e.target.dataset.field;
  state.pubOffers[Number(i)][f] = f === "accepts" ? e.target.value.split("|").map(s => s.trim()).filter(Boolean) : e.target.value;
  updatePubPreview();
});
$("pub-name").addEventListener("input", updatePubPreview);
$("pub-add").addEventListener("click", () => {
  if (state.pubOffers.length >= 30) return toast("A team can publish up to 30 participants.");
  state.pubOffers.push({ name: "New member", role: "care", shift: "mon-late", accepts: ["tue-late"] });
  renderPublisher();
});
$("pub-import-button").addEventListener("click", () => $("pub-import").click());
$("pub-import").addEventListener("change", async e => {
  try {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 100000) throw new Error("CSV file is too large.");
    state.pubOffers = parseCSV(await file.text());
    renderPublisher();
    $("pub-status").textContent = "Imported " + state.pubOffers.length + " participants.";
  } catch (err) { $("pub-status").textContent = err.message; }
  e.target.value = "";
});
$("publish-form").addEventListener("submit", async e => {
  e.preventDefault();
  try {
    await exportTeam();
    $("pub-status").textContent = "Team website downloaded. Unzip it and upload the files to any static HTTPS host.";
  } catch (err) { $("pub-status").textContent = err.message; }
});
$("pub-try").addEventListener("click", () => {
  try {
    if (state.busy) return;
    const team = publisherTeam();
    const suffix = crypto.randomUUID().slice(0, 6);
    const added = team.offers.map(o => ({ ...o, id: o.id.slice(0, 65) + "_" + suffix }));
    if (state.colleagues.length + added.length > 30) throw new Error("Too many local participants.");
    state.colleagues.push(...added);
    state.result = null; persist(); renderAll(); showView("exchange");
    toast("Team added to this browser for a local trial.");
  } catch (err) { $("pub-status").textContent = err.message; }
});

$("revoke").addEventListener("click", () => { runtime.resetConsent(); toast("Connection permissions revoked."); });
$("export-trace").addEventListener("click", () => download("roundabout-activity.json", JSON.stringify(runtime.trace, null, 2)));

$("inspect-form").addEventListener("submit", async e => {
  e.preventDefault();
  const out = $("inspect-result");
  try {
    const u = checkUrl($("inspect-url").value.trim());
    const ok = await decision({
      kind: "Connection permission", title: "Inspect this network?",
      description: "Roundabout will download and validate the public manifest and network files. It will not run the agents.",
      destination: u.href,
      buttons: [{ label: "Cancel", value: false }, { label: "Inspect", value: true, primary: true }],
    });
    if (!ok) return;
    const inspector = new Runtime();
    const site = await inspector.loadSite(new URL("./", u).href, decodeURIComponent(u.pathname.split("/").pop()));
    out.textContent = "Valid network: " + site.name + ". Front agent: " + site.network.front + ". " + site.network.agents.size + " entries. SHA-256: " + site.fingerprint.slice(0, 16) + "…";
  } catch (err) { out.textContent = "Could not inspect network: " + err.message; }
});

function syncSettings() {
  const byok = document.querySelector("input[name=mode]:checked").value === "byok";
  $("byok-fields").classList.toggle("hidden", !byok);
}
$("settings-button").addEventListener("click", () => {
  if (state.busy) return toast("Wait for the current request to finish.");
  syncSettings(); $("settings-error").textContent = ""; $("settings-dialog").showModal();
});
document.querySelectorAll("input[name=mode]").forEach(el => el.addEventListener("change", syncSettings));
$("provider").addEventListener("change", () => {
  const v = $("provider").value;
  if (v !== "custom") $("router-url").value = v;
  if (v === "https://api.otari.ai/api/v1") $("model-name").value = "alibaba/qwen3.8-flash";
  else if (v === "https://api.openai.com/v1") $("model-name").value = "gpt-4.1-mini";
  else if (v === "https://openrouter.ai/api/v1") $("model-name").value = "openai/gpt-4.1-mini";
  else if (v === "http://localhost:11434/v1") $("model-name").value = "qwen3";
});
$("close-settings").addEventListener("click", () => $("settings-dialog").close());
$("clear-key").addEventListener("click", () => {
  $("api-key").value = "";
  runtime.model = localPlanner();
  runtime.secrets.clear();
  runtime.history = [];
  document.querySelector("input[name=mode][value=local]").checked = true;
  $("mode-label").textContent = "Local planner";
  syncSettings();
  toast("Key cleared. Local planner is active.");
});
$("settings-form").addEventListener("submit", e => {
  e.preventDefault();
  try {
    const mode = document.querySelector("input[name=mode]:checked").value;
    if (mode === "local") {
      runtime.model = localPlanner();
      $("api-key").value = "";
      $("mode-label").textContent = "Local planner";
    } else {
      const baseUrl = checkUrl($("router-url").value.trim()).href;
      const model = $("model-name").value.trim();
      const apiKey = $("api-key").value.trim();
      if (!model) throw new Error("Enter a model name.");
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname);
      if (!apiKey && !local) throw new Error("Enter an API key for this router.");
      runtime.model = openAIModel({ baseUrl, model, apiKey, requireKey: !local });
      runtime.secrets = new Set([apiKey, state.profile.note].filter(Boolean));
      $("mode-label").textContent = model;
    }
    runtime.history = [];
    $("settings-dialog").close();
    toast("Model settings saved.");
  } catch (err) { $("settings-error").textContent = err.message; }
});

async function start() {
  fillProfile();
  addChat("agent", "Hello! I can ask the connected teams for their shift offers and find a circular exchange. Your reason for swapping stays here.");
  renderAll();
  try {
    await runtime.init(new URL("./", location.href).href, "roundabout");
    renderAll();
    document.body.dataset.ready = "true";
  } catch (e) {
    addChat("agent error-message", "Could not load the agent network: " + e.message);
    $("find").disabled = true;
  }
}
start();
