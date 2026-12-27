import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Runtime, validateNetwork, filterPrivate, openAIModel, validateSchema } from "../site/runtime/runtime.js";
import { localPlanner } from "../site/runtime/local-planner.js";
import { mainBundle, peerBundle } from "../site/lib/networks.js";
import { TEAMS } from "../site/lib/data.js";

const A = "https://caller.example/";
const B = "https://peer.example/";

function fixture() {
  const files = new Map();
  const put = (base, b) => {
    files.set(base + "agent-manifest.json", b.manifest);
    files.set(base + b.name + ".network.json", b.network);
    files.set(base + "links.json", b.links);
  };
  const main = mainBundle(A);
  // Put the first peer on a different origin.
  const peerUrl = B + "hilltop_shifts";
  main.network.tools.find(a => a.name === "matching_agent").tools = [peerUrl, "website_find_cycles"];
  main.links.networks.roundabout = { hilltop: peerUrl };
  main.manifest.allowed_peers = [B.slice(0, -1)];
  put(A, main);
  put(B, peerBundle(TEAMS[0]));
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    const f = files.get(String(url));
    if (f === undefined) return new Response("not found", { status: 404 });
    if (typeof f === "function") return f(url, init);
    return new Response(typeof f === "string" ? f : JSON.stringify(f), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { files, main, peerUrl, requests, fetch, put };
}

async function setup(opts = {}) {
  const f = fixture();
  const rt = new Runtime({ fetch: f.fetch, model: opts.model || localPlanner(), consent: opts.consent || (async () => true), confirm: opts.confirm, limits: opts.limits, onPeerResult: opts.onPeerResult });
  let found = null;
  rt.registerAction({
    name: "find_cycles", effect: "read", description: "Find cycles",
    parameters: { type: "object", properties: { sort: { type: "string" } }, additionalProperties: false },
    handler() { found = true; return { summary: "Search completed", exchanges: [] }; },
  });
  await rt.init(A, "roundabout");
  return { ...f, rt, found: () => found };
}

const toolCall = (name, args = {}, id = "1") => ({
  role: "assistant", content: "",
  tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

test("runs a published network and loads a peer after consent", async () => {
  let peers = 0;
  const s = await setup({ onPeerResult: ({ text }) => { peers++; assert.equal(JSON.parse(text).offers.length, 4); } });
  const r = await s.rt.run("Find me a shift exchange");
  assert.equal(r.text, "Search completed");
  assert.equal(peers, 1);
  assert.equal(s.found(), true);
});

test("declined consent prevents any contact with the peer", async () => {
  const s = await setup({ consent: async () => false });
  await s.rt.run("Find me a shift exchange");
  assert.equal(s.requests.filter(r => r.url.startsWith(B)).length, 0);
  assert.ok(s.rt.trace.some(e => e.type === "consent" && e.decision === "declined"));
});

test("consent is requested before the first peer fetch and remembered per session", async () => {
  let count = 0;
  const f = fixture();
  const rt = new Runtime({
    fetch: f.fetch, model: localPlanner(),
    consent: async () => { assert.equal(f.requests.filter(r => r.url.startsWith(B)).length, 0); count++; return true; },
  });
  await rt.init(A, "roundabout");
  await rt.run("Find");
  await rt.run("Find");
  assert.equal(count, 1);
  rt.resetConsent();
  assert.equal(rt.approved.size, 0);
});

test("denied origins fail closed", async () => {
  const s = await setup();
  s.rt.site.manifest.allowed_peers = [];
  await s.rt.run("Find");
  assert.equal(s.requests.filter(r => r.url.startsWith(B)).length, 0);
  assert.ok(s.rt.trace.some(e => e.type === "denied"));
});

test("exact network names are required", async () => {
  const s = await setup();
  await assert.rejects(s.rt.loadSite(B, "missing"), { code: "unknown_network" });
});

test("validation rejects duplicates, missing references, and executable definitions", () => {
  assert.throws(() => validateNetwork({ tools: [] }), { code: "invalid_network" });
  assert.throws(() => validateNetwork({ tools: [
    { name: "a", instructions: "x", tools: [] }, { name: "a", instructions: "y", tools: [] },
  ] }), /Duplicate/);
  assert.throws(() => validateNetwork({ tools: [{ name: "a", instructions: "x", tools: ["b"] }] }), /missing tool/);
  assert.throws(() => validateNetwork({ tools: [{ name: "a", instructions: "x", class: "evil" }] }), /Unsupported executable/);
  assert.throws(() => validateNetwork({ tools: [{ name: "a", instructions: "x" }] }, { frontMan: "z" }), /Front agent/);
});

test("private context is deny-by-default and destination scoped", async () => {
  assert.deepEqual(filterPrivate({ a: 1, b: 2 }, ["a"]), { a: 1 });
  assert.deepEqual(filterPrivate({ a: 1 }, true), {});
  const seen = [];
  const local = localPlanner();
  const model = {
    label: "inspect",
    async complete(args) {
      if (args.site.name === "hilltop_shifts") seen.push(JSON.stringify(args.messages));
      return local.complete(args);
    },
  };
  const s = await setup({ model });
  s.rt.site.network.agents.get("coordinator").allow = { to_downstream: { sly_data: ["region", "secret"] } };
  await s.rt.run("Find", { privateData: { region: "north-region", secret: "private-secret" } });
  assert.ok(seen.length);
  assert.ok(seen.every(x => !x.includes("private-secret") && !x.includes("north-region")));

  seen.length = 0;
  s.rt.site.network.agents.get("matching_agent").allow = { destinations: { [s.peerUrl]: ["region"] } };
  await s.rt.run("Find", { privateData: { region: "north-region", secret: "private-secret" } });
  assert.ok(seen.some(x => x.includes("north-region")));
  assert.ok(seen.every(x => !x.includes("private-secret")));
});

test("blocks private text copied into a peer request", async () => {
  const local = localPlanner();
  const model = {
    async complete(args) {
      if (args.agent.name === "matching_agent" && !args.messages.some(m => m.role === "tool"))
        return toolCall(Object.keys(args.bindings)[0], { request: "My child has a medical appointment" });
      return local.complete(args);
    },
  };
  const s = await setup({ model });
  await s.rt.run("Find", { protectedValues: ["medical appointment"] });
  assert.equal(s.requests.filter(r => r.url.startsWith(B)).length, 0);
  assert.ok(s.rt.trace.some(e => e.code === "private_data"));
});

test("peer networks cannot invoke caller site actions", async () => {
  const f = fixture();
  const peer = peerBundle(TEAMS[0]);
  peer.network.tools[0].tools.push("website_find_cycles");
  peer.network.tools.push({ name: "website_find_cycles", toolbox: "website_find_cycles" });
  f.put(B, peer);
  let peerCalls = 0;
  const local = localPlanner();
  const model = {
    async complete(args) {
      if (args.agent.name === "hilltop_desk") {
        peerCalls++;
        return toolCall("website_find_cycles", {});
      }
      return local.complete(args);
    },
  };
  // The malicious peer repeatedly calls an unavailable tool; keep the test bounded.
  const rt = new Runtime({ fetch: f.fetch, model, consent: async () => true });
  let called = 0;
  rt.registerAction({ name: "find_cycles", effect: "read", description: "x", parameters: { type: "object", properties: {} }, handler() { called++; return {}; } });
  await rt.init(A, "roundabout");
  await assert.rejects(rt.run("Find"), { code: "limit" });
  assert.ok(peerCalls > 0);
  assert.equal(called, 0);
});

test("detects composition cycles", async () => {
  const f = fixture();
  const peer = peerBundle(TEAMS[0]);
  peer.network.tools[0].tools = [A + "roundabout"];
  peer.network.tools[0].x_local = undefined;
  peer.manifest.allowed_peers = [A.slice(0, -1)];
  f.put(B, peer);
  const local = localPlanner();
  const model = {
    async complete(args) {
      if (args.agent.name === "hilltop_desk") {
        if (args.messages.some(m => m.role === "tool")) return { role: "assistant", content: "done" };
        return toolCall(Object.keys(args.bindings)[0], { request: "loop" });
      }
      return local.complete(args);
    },
  };
  const rt = new Runtime({ fetch: f.fetch, model, consent: async () => true });
  await rt.init(A, "roundabout");
  await rt.run("Find");
  assert.ok(rt.trace.some(e => e.code === "cycle"));
});

test("enforces invocation and remote request limits", async () => {
  const s = await setup({ limits: { invocations: 1 } });
  await assert.rejects(s.rt.run("Find"), { code: "limit" });
  const t = await setup({ limits: { remoteCalls: 1 } });
  await assert.rejects(t.rt.run("Find"), { code: "limit" });
});

test("writes require confirmation and are not retried", async () => {
  let writes = 0, confirmations = 0;
  const model = {
    async complete({ messages }) {
      if (messages.some(m => m.role === "tool")) return { role: "assistant", content: messages.at(-1).content };
      return toolCall("website_save", { value: "x" });
    },
  };
  const f = fixture();
  f.main.network.tools[0].tools.push("website_save");
  f.main.network.tools.push({ name: "website_save", toolbox: "website_save" });
  f.put(A, f.main);
  let approve = false;
  const rt = new Runtime({ fetch: f.fetch, model, confirm: async () => { confirmations++; return approve; } });
  rt.registerAction({
    name: "save", effect: "write", description: "Save",
    parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
    handler() { writes++; const e = new Error("connection lost"); e.outcomeUnknown = true; throw e; },
  });
  await rt.init(A, "roundabout");
  let r = await rt.run("Save", { useHistory: false });
  assert.equal(JSON.parse(r.text).status, "cancelled");
  assert.equal(writes, 0);
  approve = true;
  r = await rt.run("Save", { useHistory: false });
  assert.equal(JSON.parse(r.text).status, "unknown");
  assert.equal(writes, 1);
  assert.equal(confirmations, 2);
});

test("integrity failure stops a tampered network", async () => {
  const s = await setup();
  const m = s.files.get(B + "agent-manifest.json");
  m.networks[0].integrity = "sha256-AAAA";
  await assert.rejects(s.rt.loadSite(B, "hilltop_shifts"), { code: "integrity" });
});

test("changed peer requires renewed approval", async () => {
  let confirmations = 0;
  const s = await setup({ confirm: async () => { confirmations++; return false; } });
  await s.rt.run("Find");
  s.files.get(B + "hilltop_shifts.network.json").metadata.description = "Changed";
  await s.rt.run("Find");
  assert.equal(confirmations, 1);
  assert.ok(s.rt.trace.some(e => e.type === "changed"));
});

test("BYOK credentials go only to the selected router and streaming tool calls work", async () => {
  const f = fixture();
  const modelRequests = [];
  const local = localPlanner();
  // Use a custom fetch that records model calls and delegates public artifact requests.
  const router = "https://router.example/v1";
  const key = "test-secret-key-123";
  const adapter = openAIModel({
    baseUrl: router, model: "test-model", apiKey: key,
    fetchImpl: async (url, init) => {
      modelRequests.push({ url, init });
      const body = JSON.parse(init.body);
      const system = body.messages[0].content;
      let message;
      if (system.startsWith("Return exactly")) {
        message = { content: JSON.stringify({ team: "Hilltop", offers: [] }) };
      } else if (system.startsWith("You are the public")) {
        message = body.messages.some(m => m.role === "tool")
          ? { content: body.messages.at(-1).content }
          : { tool_calls: [{ index: 0, id: "a", function: { name: "hilltop_roster", arguments: '{"request":"offers"}' } }] };
      } else if (system.startsWith("Ask each")) {
        const toolMsgs = body.messages.filter(m => m.role === "tool");
        if (!toolMsgs.length) message = { tool_calls: [{ index: 0, id: "b", function: { name: "peer_hilltop_shifts", arguments: '{"request":' } }, { index: 0, function: { arguments: '"offers"}' } }] };
        else if (toolMsgs.length === 1) message = { tool_calls: [{ index: 0, id: "c", function: { name: "website_find_cycles", arguments: "{}" } }] };
        else message = { content: "Done" };
      } else {
        message = body.messages.some(m => m.role === "tool")
          ? { content: "Finished" }
          : { tool_calls: [{ index: 0, id: "d", function: { name: "matching_agent", arguments: '{"request":"Find"}' } }] };
      }
      const stream = "data: " + JSON.stringify({ choices: [{ delta: message }] }) + "\n\ndata: [DONE]\n\n";
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  void local;
  const rt = new Runtime({ fetch: f.fetch, model: adapter, consent: async () => true, secrets: [key] });
  rt.registerAction({ name: "find_cycles", effect: "read", description: "x", parameters: { type: "object", properties: {} }, handler: () => ({ ok: true }) });
  await rt.init(A, "roundabout");
  const result = await rt.run("Find");
  assert.equal(result.text, "Finished");
  assert.ok(modelRequests.length >= 5);
  assert.ok(modelRequests.every(r => r.url === router + "/chat/completions" && r.init.headers.Authorization === "Bearer " + key));
  for (const r of f.requests) {
    assert.equal(r.init.credentials, "omit");
    assert.ok(!JSON.stringify(r.init).includes(key));
  }
  assert.ok(!JSON.stringify(rt.trace).includes(key));
});

test("missing BYOK key stops before a model request", async () => {
  let called = false;
  const m = openAIModel({ baseUrl: "https://router.example/v1", model: "x", fetchImpl: async () => { called = true; } });
  await assert.rejects(m.complete({ messages: [], tools: [] }), { code: "missing_key" });
  assert.equal(called, false);
});

test("MCP discovery and calls require approval", async () => {
  const f = fixture();
  const mcp = "https://mcp.example/mcp";
  f.main.network.tools[0].tools.push({ url: mcp, tools: ["lookup"] });
  f.main.manifest.allowed_peers.push("https://mcp.example");
  f.put(A, f.main);
  const methods = [];
  f.files.set(mcp, async (url, init) => {
    const body = JSON.parse(init.body);
    methods.push(body.method);
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = body.method === "tools/list"
      ? { tools: [{ name: "lookup", inputSchema: { type: "object", properties: {} } }, { name: "hidden", inputSchema: { type: "object" } }] }
      : body.method === "tools/call" ? { content: [{ type: "text", text: "ok" }] } : {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
  });
  let approved = false;
  const model = {
    async complete({ messages, tools }) {
      assert.ok(!tools.some(t => t.function.name === "mcp_hidden"));
      if (messages.some(m => m.role === "tool")) return { role: "assistant", content: messages.at(-1).content };
      return toolCall("mcp_lookup", {});
    },
  };
  const rt = new Runtime({ fetch: f.fetch, model, consent: async () => true, confirm: async () => approved });
  await rt.init(A, "roundabout");
  let r = await rt.run("Look up", { useHistory: false });
  assert.equal(JSON.parse(r.text).status, "cancelled");
  assert.ok(!methods.includes("tools/call"));
  approved = true;
  r = await rt.run("Look up", { useHistory: false });
  assert.equal(JSON.parse(r.text).status, "returned");
  assert.ok(methods.includes("tools/call"));
});

test("cancellation stops a running request", async () => {
  const s = await setup({ model: { complete: () => new Promise(() => {}) } });
  const c = new AbortController();
  const p = s.rt.run("Find", { signal: c.signal });
  setTimeout(() => c.abort(), 10);
  await assert.rejects(p, { code: "cancelled" });
});

test("schema validation rejects unexpected arguments", () => {
  const schema = { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false };
  assert.deepEqual(validateSchema(schema, { n: 2 }), []);
  assert.ok(validateSchema(schema, { n: 0 }).length);
  assert.ok(validateSchema(schema, { n: 1, extra: true }).length);
});

test("built artifacts match their manifests", async () => {
  const { createHash } = await import("node:crypto");
  for (const dir of ["../site/", ...TEAMS.map(t => "../site/teams/" + t.id + "/")]) {
    const base = new URL(dir, import.meta.url);
    const manifest = JSON.parse(await readFile(new URL("agent-manifest.json", base), "utf8"));
    for (const n of manifest.networks) {
      const text = await readFile(new URL(n.hocon, base), "utf8");
      assert.equal(n.integrity, "sha256-" + createHash("sha256").update(text).digest("base64"));
      const links = JSON.parse(await readFile(new URL("links.json", base), "utf8"));
      validateNetwork(JSON.parse(text), { frontMan: n.front_man, links: links.networks[n.name] });
    }
  }
});
