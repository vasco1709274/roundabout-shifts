# Roundabout

**Find circular shift exchanges across independent team websites.**

Shift workers often need to give away a shift for childcare, study, or an appointment. A direct swap requires another person who wants exactly that shift and offers one you can work. Roundabout finds a circle instead: you take Ana's shift, Ana takes Bruno's, and Bruno takes yours. Every shift stays covered.

- Live site: https://vasco1709274.github.io/roundabout-shifts/
- Source: https://github.com/vasco1709274/roundabout-shifts

The included teams and participants are fictional. The project is an original entry for the Open Agentic Web Challenge.

![Roundabout exchange](docs/screenshots/exchange.png)

## Features

- Loads agent networks published by independent teams, after the visitor approves each connection.
- Finds exchanges of two to four people, checking roles, accepted shifts, and at least 11 hours of rest around fixed commitments.
- Ranks exchanges by fairness, number of people, or the visitor's preferences, and explains why individual shifts don't work.
- Saves a draft proposal only after confirmation. Download a text proposal or a calendar file. Saving does not contact anyone or change a roster.
- Keeps the visitor's reason for swapping in the browser.
- Publishes a complete static agentic website for another team as a downloadable ZIP, with manual entry or CSV import.
- Works without an API key using a clearly labelled deterministic local planner. Visitors can optionally connect an OpenAI-compatible language model.

## Open agentic web architecture

The site implements the [Open Agentic Web MVP Profile](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md) (0.3).

| File | Purpose |
| --- | --- |
| `site/agent-manifest.json` | Public index, front agent, inference settings, and peer policy |
| `site/roundabout.network.json` | Coordinator, matching agent, and proposal agent |
| `site/links.json` | Links to the team networks |
| `site/teams/*/` | Three independently usable team websites, each publishing its own two-agent network |
| `site/runtime/runtime.js` | Reusable browser runtime: validation, delegation, streaming model calls, MCP, consent, private context, and limits |
| `site/runtime/local-planner.js` | Key-free planner that drives the same runtime loop |
| `site/lib/solver.js` | Deterministic exchange search and verification |

The runtime is dependency-free and can be reused by other sites. It verifies SHA-256 integrity values declared in manifests and asks again if a peer network changes during a session.

On GitHub Pages, the demo team sites are separate paths on the same origin. The local development server serves each team on a separate port to exercise cross-origin loading. The runtime requests consent for every team site in either case.

## Run locally

Requires Node.js 22 or newer. No installation is needed.

```sh
npm start
```

Open http://127.0.0.1:8080/. Use `npm start -- --same-origin` to serve everything from one origin.

Rebuild the published network files after changing team data:

```sh
npm run build
# or, for another host:
node scripts/build.mjs --base https://example.org/roundabout/
```

## Tests

```sh
npm test
pip install playwright
npm run test:browser
```

The browser tests use installed Google Chrome or Chromium when available, otherwise Playwright's Chromium.

## Deploy

The contents of `site/` are deployed to the `gh-pages` branch and served by GitHub Pages. Any static HTTPS host works if it serves the public JSON files with CORS enabled.

## Limitations

- The demo uses a fixed sample week, 18–24 January 2027.
- A saved proposal is a draft. Participants and supervisors must still agree to the exchange.
- Published team offers are public. Team leads should use nicknames and obtain permission before publishing.
- The local planner supports the workflows declared by Roundabout networks. Other networks generally need a connected language model.
- If you connect a language model, your chat messages and the availability data returned by site tools are sent to the model router you selected.

## License

MIT. Built with AI assistance.
