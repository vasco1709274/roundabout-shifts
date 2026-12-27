import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { TEAMS, PRODUCTION_BASE } from "../site/lib/data.js";
import { mainBundle, peerBundle } from "../site/lib/networks.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = path.join(root, "site");
const json = x => JSON.stringify(x, null, 2) + "\n";

export async function writeBundle(dir, bundle) {
  await mkdir(dir, { recursive: true });
  const text = json(bundle.network);
  bundle.manifest.networks[0].integrity = "sha256-" + createHash("sha256").update(text).digest("base64");
  await writeFile(path.join(dir, bundle.name + ".network.json"), text);
  await writeFile(path.join(dir, "agent-manifest.json"), json(bundle.manifest));
  await writeFile(path.join(dir, "links.json"), json(bundle.links));
}

const base = process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : PRODUCTION_BASE;
await writeBundle(site, mainBundle(base));
const template = await readFile(path.join(root, "scripts", "team-template.html"), "utf8");
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
for (const team of TEAMS) {
  const dir = path.join(site, "teams", team.id);
  await writeBundle(dir, peerBundle(team, base));
  await writeFile(path.join(dir, "index.html"), template.replaceAll("{{NAME}}", esc(team.name)).replaceAll("{{ID}}", esc(team.id)).replaceAll("{{DESCRIPTION}}", esc(team.description)));
}
await writeFile(path.join(site, ".nojekyll"), "");
console.log("Built Roundabout and " + TEAMS.length + " team networks for " + base);
