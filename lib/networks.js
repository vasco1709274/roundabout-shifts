import { TEAMS, PRODUCTION_BASE } from "./data.js";

export const requestFn = description => ({
  description,
  parameters: {
    type: "object",
    properties: { request: { type: "string", description: "The complete request." } },
    required: ["request"],
    additionalProperties: false,
  },
});

const router = {
  base_url: "https://api.otari.ai/api/v1",
  mock: false,
  byok_router: "https://api.otari.ai/api/v1",
  default_mode: "browser-local-planner",
};

export function peerBundle(team, base = PRODUCTION_BASE) {
  const name = team.id + "_shifts";
  const offers = team.offers.map(o => ({ ...o, team: team.name }));
  const payload = { team: team.name, offers };
  const front = team.id + "_desk";
  const roster = team.id + "_roster";
  const network = {
    metadata: {
      name,
      front_man: front,
      description: team.name + " publishes the shifts its team members want to exchange.",
      license: "MIT",
    },
    llm_config: { model_name: "alibaba/qwen3.8-flash" },
    max_steps: 6,
    tools: [
      {
        name: front,
        function: requestFn("Returns the shift exchange offers published by " + team.name + "."),
        instructions: "You are the public shift desk for " + team.name + ". Ask " + roster + " for the published offers and return its JSON object unchanged, with no additional text. Never ask for personal information.",
        tools: [roster],
        x_local: { kind: "peer_front" },
      },
      {
        name: roster,
        function: requestFn("Returns this team's published offers."),
        instructions: "Return exactly the following JSON object and nothing else. These are the only published offers.\n" + JSON.stringify(payload),
        tools: [],
        x_local: { kind: "roster", ...payload },
      },
    ],
  };
  const manifest = {
    brand: team.name,
    networks: [{
      name, front_man: front, hocon: "./" + name + ".network.json",
      description: network.metadata.description,
      tags: ["shift-exchange", "roundabout"],
      sample_queries: ["Which shifts can your team exchange?"],
    }],
    llm_router: router,
    allowed_peers: [],
    peer_policy: { mode: "closed", deny_origins: [], note: "This team publishes read-only offers and contacts no other sites." },
    linking: { protocol: "nsdeploy-link/v1", exports: [{ network: name, front_man: front, aliases: [name, front], url: name }], imports: [] },
    deployment: { mode: "static", self_contained_runtime: true, browser_mock: false, direct_byok: true },
  };
  return { name, network, manifest, links: { version: 1, networks: { [name]: {} } } };
}

export function mainBundle(base = PRODUCTION_BASE) {
  const name = "roundabout";
  const links = Object.fromEntries(TEAMS.map(t => [t.id, base + "teams/" + t.id + "/" + t.id + "_shifts"]));
  const origins = [...new Set(Object.values(links).map(u => new URL(u).origin))];
  const toolbox = n => ({ name: "website_" + n, toolbox: "website_" + n });
  const network = {
    metadata: {
      name,
      front_man: "coordinator",
      description: "Finds circular shift exchanges across independently published team networks while preserving coverage, roles and rest periods.",
      license: "MIT",
    },
    llm_config: { model_name: "alibaba/qwen3.8-flash" },
    max_steps: 12,
    link_labels: Object.fromEntries(TEAMS.map(t => [links[t.id], t.name])),
    tools: [
      {
        name: "coordinator",
        function: requestFn("Coordinates shift exchange searches and draft proposals."),
        instructions: "You are Roundabout, a shift exchange assistant. For requests to find exchanges, delegate to matching_agent. For requests to save an exchange or list saved proposals, delegate to proposal_agent. Only save when the user explicitly asks. Pass the user's request through unchanged. Explain results briefly in plain English. You cannot contact coworkers or change an employer's roster; saved items are draft proposals.",
        tools: ["matching_agent", "proposal_agent"],
        allow: { to_downstream: { sly_data: ["sensitive_text"] } },
        x_local: { kind: "coordinator" },
      },
      {
        name: "matching_agent",
        function: requestFn("Collects published offers from team networks and computes valid exchanges."),
        instructions: "Ask each connected team network for its published shift offers. Send only a generic request for offers; never include the user's private information. Then call website_find_cycles with sort balanced, shortest, or mine. The website computes exchanges from the actual team responses and the user's local profile. Report the result accurately, including any team that declined or failed.",
        tools: [...Object.values(links), "website_find_cycles"],
        allow: { destinations: {} },
        x_local: { kind: "matching" },
      },
      {
        name: "proposal_agent",
        function: requestFn("Saves a user-selected draft exchange or lists saved proposals."),
        instructions: "If the user explicitly asks to save an exchange, call website_save_proposal with the exact exchange id. If they ask to see saved proposals, call website_list_proposals. Do nothing else.",
        tools: ["website_save_proposal", "website_list_proposals"],
        x_local: { kind: "proposal" },
      },
      toolbox("find_cycles"),
      toolbox("save_proposal"),
      toolbox("list_proposals"),
    ],
  };
  const manifest = {
    brand: "Roundabout",
    networks: [{
      name, front_man: "coordinator", hocon: "./roundabout.network.json",
      description: network.metadata.description,
      tags: ["shift-exchange", "coordination", "privacy"],
      sample_queries: ["Find me a shift exchange", "Find the shortest exchange", "Show my saved proposals"],
    }],
    llm_router: router,
    allowed_peers: origins,
    peer_policy: { mode: "closed", deny_origins: [], note: "Contacts only listed team networks after visitor consent, or a team URL explicitly added by the visitor." },
    linking: {
      protocol: "nsdeploy-link/v1",
      exports: [{ network: name, front_man: "coordinator", aliases: [name, "coordinator"], url: name }],
      imports: Object.values(links),
    },
    deployment: { mode: "static", self_contained_runtime: true, browser_mock: false, direct_byok: true },
    actions: { version: 1, module: "./app.js", agentTools: ["find_cycles", "save_proposal", "list_proposals"] },
  };
  return { name, network, manifest, links: { version: 1, networks: { [name]: links } } };
}
