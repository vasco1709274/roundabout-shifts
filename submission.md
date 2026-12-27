# Roundabout — Devpost submission

**Project name:** Roundabout

**Tagline:** No direct swap? Find a circular shift exchange across independent team websites.

**Entrant:** Vasco Miguel Mendes Amaral (individual)

**Live website:** https://vasco1709274.github.io/roundabout-shifts/

**Source code:** https://github.com/vasco1709274/roundabout-shifts

**Demo video:** Upload `roundabout-demo.mp4` to YouTube as a public video and paste its URL here.

**Built with:** HTML, CSS, JavaScript, JSON, Web Crypto, Open Agentic Web MVP Profile 0.3, MCP, Node.js, Playwright

## Inspiration

Shift workers in care, hospitality, and retail often need to give away a shift for a family appointment, a class, or another commitment. A direct swap only works when two people want each other's shifts. When that fails, the worker may have to ask a supervisor for an exception or leave the shift uncovered. Small teams also tend to keep their schedules separately, so useful exchanges between teams go unnoticed.

## What it does

Roundabout finds circular exchanges. You take Ana's shift, Ana takes Bruno's, and Bruno takes yours. Every shift remains covered by someone with the right role.

The visitor chooses a shift to give away, ranks the shifts they can work, and adds any fixed shifts they must keep. Roundabout then asks independently published team websites for their offers, after asking the visitor for permission. It finds exchanges involving two to four people, ranks them, and explains why other shifts don't work.

The visitor reviews an exchange and confirms saving it as a draft. They can download the proposal or add the proposed shift to a calendar. Roundabout does not notify coworkers or change an employer's roster.

Team leads can use the built-in publishing tool to download a complete static agentic website for their own team, entering offers manually or importing a CSV file.

## How we built it

Roundabout is a static website built with standard HTML, CSS, JavaScript, and JSON, without runtime dependencies. It follows the Open Agentic Web MVP Profile 0.3.

- The main site publishes an agent manifest, a three-agent network, and links to team networks.
- Three fictional care teams each publish an independent two-agent network. Each team website can also be used on its own.
- A dependency-free browser runtime loads and validates these networks, runs agents, delegates between them, and enforces consent, private-context rules, integrity checks, and execution limits.
- A deterministic solver searches for valid cycles and checks roles, availability, and rest periods.
- The default local planner lets anyone try the complete workflow without an API key. Visitors can optionally bring their own OpenAI-compatible language model.

## Challenges

The main challenge was coordinating information from several independent sites while keeping the visitor's personal details private. Roundabout sends team agents only a generic request for published offers. The matching calculation happens in the visitor's browser, and the visitor must approve connections and saved changes.

Another challenge was making the site usable by judges without requiring them to create an account or provide an API key. The local planner and external models use the same runtime and published network definitions.

## Accomplishments

- A complete workflow from entering availability to downloading a shift exchange proposal.
- Interoperable team websites that publish declarative agent networks.
- A reusable browser runtime and a tool that lets any team publish its own agentic website.
- Automated unit, runtime, and browser tests, including cross-origin consent, privacy, and publishing flows.

## What we learned

Publishing agents as declarative data makes it possible for small organizations to participate in an agentic web without operating a central platform. Clear boundaries between what agents collect and what deterministic code verifies also make the resulting decisions easier to explain.

## What's next

Pilot Roundabout with small care cooperatives and hospitality teams. Add support for recurring weeks, signed confirmations from participants, and supervisor approval, while keeping personal reasons for swapping private.

## Shared community tools

- [Reusable browser runtime](https://github.com/vasco1709274/roundabout-shifts/blob/main/site/runtime/runtime.js)
- [Team website publisher](https://vasco1709274.github.io/roundabout-shifts/) — open the **Publish a team** tab.

## Testing instructions

1. Open the live website. No account or API key is required.
2. Keep the sample shift details and click **Find my exchange**.
3. Approve the connection to the three teams.
4. Compare the exchanges and save one as a draft.
5. Open **Proposals** to download the draft or a calendar file.
6. Open **Publish a team** to create another team website.

The demonstration teams and participants are fictional. This project was created during the hackathon submission period with AI assistance. The demo video uses synthetic narration.

## Screenshots

- `docs/screenshots/exchange.png`
- `docs/screenshots/consent.png`
- `docs/screenshots/proposals.png`
- `docs/screenshots/publish.png`
