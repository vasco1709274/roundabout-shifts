import { Runtime } from "./runtime/runtime.js";
import { localPlanner, extractOffers } from "./runtime/local-planner.js";
import { formatShift, ROLES, validatePerson } from "./lib/solver.js";

const id = document.body.dataset.team;
const name = id + "_shifts";
const base = new URL("./", location.href).href;
document.getElementById("network-url").textContent = new URL(name, base).href;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const runtime = new Runtime({ model: localPlanner() });

async function run() {
  const out = document.getElementById("team-output");
  try {
    if (!runtime.site) await runtime.init(base, name);
    const result = await runtime.run("Which shifts can your team exchange?");
    const data = extractOffers(result.text);
    if (!data) throw new Error("The team agent returned an unreadable response.");
    document.getElementById("team-table").innerHTML = "<table><thead><tr><th>Person</th><th>Role</th><th>Wants to give away</th><th>Can work instead</th></tr></thead><tbody>" +
      data.offers.map(validatePerson).map(o => "<tr><td><strong>" + esc(o.name) + "</strong></td><td>" + esc(ROLES[o.role]) + "</td><td>" + esc(formatShift(o.shift, true)) + "</td><td>" + esc(o.accepts.map(a => formatShift(a)).join(", ")) + "</td></tr>").join("") + "</tbody></table>";
    out.textContent = "Agent response\n" + JSON.stringify(data, null, 2);
    document.body.dataset.ready = "true";
  } catch (e) {
    out.textContent = e.message;
    out.classList.remove("hidden");
  }
}
document.getElementById("run-team").addEventListener("click", async () => {
  await run();
  document.getElementById("team-output").classList.remove("hidden");
});
run();
