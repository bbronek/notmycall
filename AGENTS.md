# notmycall

Node.js 22 or newer. Run `npm ci`, then `npm test`. The `notmycall` MCP server in `.mcp.json` also needs
`npm run build` and `npm link`. The tests need no network and no secrets.

[CONTRIBUTING.md](CONTRIBUTING.md) has a map of the code and the rules for tests and commits. Follow them, and run
`npm run check` and `npm run check:commits -- main` before you open a pull request.

<!-- notmycall:start -->
## Decisions (notmycall)

- Before a task, call find_decision with the topic and the paths you will touch, and follow what it finds.
- If the task has a spec or an ADR, read it first. Where it is silent, call ask_decider with it as origin.
- When a requirement is missing and the choice changes what users see, a public API, a data model, a dependency,
  security or cost, do not guess: call ask_decider.
- Choose the priority by the cost of a wrong guess: fyi or can-wait when it is cheap to undo, blocking when it is
  not, urgent only when something is at risk right now.
- When a person decides something in chat, call record_decision.
- Do not ask what the code, the tests or a search can tell you.
<!-- notmycall:end -->
