// Key-free local planner. It drives the same runtime loop as an external LLM,
// using the published network's declarative x_local fields. It is not a language model.

let counter = 0;
const call = (name, args) => ({
  id: "local_" + (++counter),
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const reply = content => ({ role: "assistant", content });
const calls = (...c) => ({ role: "assistant", content: "", tool_calls: c });

function parse(text) {
  if (typeof text !== "string") return text;
  try { return JSON.parse(text); } catch { return null; }
}

export function extractOffers(text) {
  if (typeof text !== "string") return null;
  let obj = parse(text);
  if (!obj) {
    const fenced = text.match(/\x60\x60\x60(?:json)?\s*([\s\S]*?)\x60\x60\x60/);
    if (fenced) obj = parse(fenced[1]);
  }
  if (!obj) {
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a >= 0 && b > a) obj = parse(text.slice(a, b + 1));
  }
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.offers)) return null;
  return obj;
}

export function intentOf(input) {
  const s = String(input || "").toLowerCase();
  const save = String(input || "").match(/\bsave\s+(?:proposal\s+|exchange\s+)?(ring-[a-zA-Z0-9_-]+)/i);
  if (save) return { type: "save", id: save[1] };
  if (/\b(saved|my proposals|list proposals|show proposals)\b/.test(s)) return { type: "list" };
  if (/\b(help|what can you do|how does this work)\b/.test(s)) return { type: "help" };
  if (/\b(shortest|fewest)\b/.test(s)) return { type: "find", sort: "shortest" };
  if (/\b(my preference|my favourite|my favorite|best for me)\b/.test(s)) return { type: "find", sort: "mine" };
  return { type: "find", sort: "balanced" };
}

export const HELP = "I can find circular shift exchanges across the connected teams, show your saved proposals, or save an exchange you choose. Try “Find me a shift exchange” or “Find the shortest exchange”.";

export function summarizeSearch(r) {
  if (!r) return "The search did not return a usable result.";
  if (!r.exchanges?.length) {
    return "No valid exchange was found with the teams that responded. Try adding more shifts you can work or connecting another team.";
  }
  const first = r.exchanges[0];
  const names = first.people.map(p => p.name).join(" → ");
  const direct = r.directCount === 0 ? "No direct two-person swap works" : r.directCount + " direct swap" + (r.directCount === 1 ? "" : "s") + " available";
  return direct + ". Found " + r.exchanges.length + " valid exchange" + (r.exchanges.length === 1 ? "" : "s") +
    ". The top option is a " + first.size + "-person exchange: " + names + " → You. Every shift remains covered.";
}

export function localPlanner() {
  return {
    label: "Local planner (no key)",
    local: true,
    async complete({ messages, agent, bindings }) {
      const userIndex = messages.map(m => m.role).lastIndexOf("user");
      const input = messages[userIndex]?.content || "";
      const done = messages.slice(userIndex + 1).filter(m => m.role === "tool");
      const byName = n => done.filter(m => m.name === n);
      const available = Object.keys(bindings);
      const plan = agent.x_local || {};
      const kind = plan.kind;

      if (kind === "roster") {
        return reply(JSON.stringify({ team: plan.team, offers: plan.offers || [] }));
      }
      if (kind === "peer_front") {
        if (done.length) {
          const d = done[done.length - 1];
          return reply(d.content);
        }
        const target = available.find(n => bindings[n].kind === "agent");
        if (!target) return reply(JSON.stringify({ error: "No roster agent is available." }));
        return calls(call(target, { request: "Return the team's published shift offers as JSON." }));
      }
      if (kind === "coordinator") {
        if (done.length) return reply(readable(done[done.length - 1].content));
        const intent = intentOf(input);
        if (intent.type === "help") return reply(HELP);
        const target = intent.type === "save" || intent.type === "list" ? "proposal_agent" : "matching_agent";
        if (!available.includes(target)) return reply("The required agent is not available.");
        return calls(call(target, { request: input }));
      }
      if (kind === "matching") {
        const peers = available.filter(n => bindings[n].kind === "peer");
        const pending = peers.filter(n => !byName(n).length);
        if (pending.length) {
          // Call one at a time so consent and traces remain easy to follow.
          return calls(call(pending[0], { request: "Please return your team's published shift offers for the week of 18 January 2027." }));
        }
        if (!byName("website_find_cycles").length) {
          if (!available.includes("website_find_cycles")) return reply("Shift matching is only available on the Roundabout website.");
          const intent = intentOf(input);
          return calls(call("website_find_cycles", { sort: intent.sort || "balanced" }));
        }
        const out = parse(byName("website_find_cycles")[0].content);
        if (out?.status !== "succeeded") return reply("Could not find exchanges: " + (out?.message || "unknown error"));
        return reply(out.result.summary);
      }
      if (kind === "proposal") {
        if (done.length) {
          const out = parse(done[done.length - 1].content);
          if (out?.status === "cancelled") return reply("Proposal not saved. Nothing was changed.");
          if (out?.status !== "succeeded") return reply("Could not complete this request: " + (out?.message || "unknown error"));
          if (out.result?.message) return reply(out.result.message);
          return reply(JSON.stringify(out.result));
        }
        const intent = intentOf(input);
        if (intent.type === "save") return calls(call("website_save_proposal", { exchange_id: intent.id }));
        return calls(call("website_list_proposals", {}));
      }

      // Generic fallback for other published networks: call readable local actions,
      // otherwise report that this network needs an LLM.
      const readableActions = available.filter(n => bindings[n].kind === "action");
      if (!done.length && readableActions.length) {
        return reply("This network does not define a local plan. Connect a language model in Model settings to run it.");
      }
      return reply("This network does not define a local plan. Connect a language model in Model settings to run it.");
    },
  };
}

function readable(content) {
  const obj = parse(content);
  if (obj && typeof obj === "object" && (obj.status === "error" || obj.status === "cancelled"))
    return obj.message || "The request could not be completed.";
  return content;
}
