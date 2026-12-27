import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { TEAMS, PRODUCTION_BASE } from "../site/lib/data.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../site");
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".txt": "text/plain; charset=utf-8",
};

export async function startServer({ port = 8080, separateOrigins = true } = {}) {
  const servers = [];
  let ports = [];
  const listen = (server, p) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p, "127.0.0.1", () => { server.off("error", reject); resolve(server.address().port); });
  });

  const count = separateOrigins ? TEAMS.length + 1 : 1;
  for (let i = 0; i < count; i++) {
    const server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url, "http://127.0.0.1");
        let file = path.resolve(root, "." + decodeURIComponent(u.pathname));
        if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
        if ((await stat(file)).isDirectory()) {
          if (!u.pathname.endsWith("/")) { res.writeHead(301, { Location: u.pathname + "/" }); res.end(); return; }
          file = path.join(file, "index.html");
        }
        let body = await readFile(file);
        if (file.endsWith(".json")) {
          const localize = text => {
            if (separateOrigins) {
              TEAMS.forEach((t, j) => {
                text = text.replaceAll(PRODUCTION_BASE + "teams/" + t.id + "/", "http://127.0.0.1:" + ports[j + 1] + "/teams/" + t.id + "/");
              });
            } else {
              text = text.replaceAll(PRODUCTION_BASE, "http://127.0.0.1:" + ports[0] + "/");
            }
            return text;
          };
          let text = localize(body.toString("utf8"));
          if (file === path.join(root, "agent-manifest.json")) {
            const data = JSON.parse(text);
            data.allowed_peers = separateOrigins ? ports.slice(1).map(p => "http://127.0.0.1:" + p) : ["http://127.0.0.1:" + ports[0]];
            const def = localize(await readFile(path.join(root, "roundabout.network.json"), "utf8"));
            data.networks[0].integrity = "sha256-" + createHash("sha256").update(def).digest("base64");
            text = JSON.stringify(data, null, 2);
          }
          body = Buffer.from(text);
        }
        res.writeHead(200, {
          "Content-Type": types[path.extname(file)] || "application/octet-stream",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(body);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
      }
    });
    servers.push(server);
  }
  try {
    for (let i = 0; i < count; i++) ports.push(await listen(servers[i], port === 0 ? 0 : port + i));
  } catch (e) {
    await Promise.all(servers.map(s => new Promise(r => s.close(() => r()))));
    throw e;
  }
  return {
    url: "http://127.0.0.1:" + ports[0] + "/",
    ports,
    close: () => Promise.all(servers.map(s => new Promise(resolve => { s.closeAllConnections?.(); s.close(resolve); }))),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const s = await startServer({ port, separateOrigins: !process.argv.includes("--same-origin") });
  console.log("Roundabout running at " + s.url);
}
