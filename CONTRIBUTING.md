# Contributing to notmycall

You can help with or without code. The most useful thing today is to [try notmycall with your agent](#pick-something-to-do) and say how it went.

## A green test run in fifteen minutes

You need Node.js 22 or newer and git. Fork the repository on GitHub, then:

```bash
git clone https://github.com/<your-account>/notmycall.git
cd notmycall
npm ci
npm test
```

The tests take a few minutes and need no network, secrets or accounts.

> [!NOTE]
> An agent that works in this repo starts notmycall from `.mcp.json`. To give it your checkout, run `npm run build` and `npm link` first, and build again after you change `src/`.

## Your first pull request

1. Create a branch: `git switch -c routing-role-order`.
2. Write a test that fails, then the change that makes it pass. The test's name is a sentence about the behavior, such as `resolves the route by area before role`.
3. Run `npm run check`. It runs the typecheck and the tests.
4. Commit by the [rules below](#commits), then run `npm run check:commits -- main`.
5. Push to your fork, open a pull request against `main` and name the issue it closes.

CI runs the same checks on Linux, macOS and Windows, and tests every commit on its own. `node scripts/check-each-commit.ts main` does that on your machine.

A maintainer reviews every pull request. Small ones that do one thing are merged fastest. To answer a review comment, fold the fix into the commit it belongs to and push with `git push --force-with-lease`.

## Pick something to do

| Without code | |
| --- | --- |
| Try an agent | Set up one that [nobody has tried](docs/setup.md#set-up-your-agent), and [say what happened](https://github.com/bbronek/notmycall/issues). |
| Try a chat | Use [Slack or Discord](docs/chat.md) for real, and say what happened. |
| Report a bug | Use the Bug template. It asks for the output of `notmycall doctor --json`. |

| With code | |
| --- | --- |
| Improve a message that confused you | Every sentence the tool prints is in [`src/texts.ts`](src/texts.ts). |
| Add a routing test | Add a case of who decides to [`test/routing.test.ts`](test/routing.test.ts). |
| Send questions somewhere new | [Write a transport](#write-a-transport-in-one-file). |
| Let an agent answer for a role | [Write an agent decider](docs/agent-deciders.md#write-your-own). |
| Build another tool on the same files | Start with [PROTOCOL.md](PROTOCOL.md) and [`conformance/`](conformance/README.md). |

Before you start on an open issue, say so in a comment, and ask there if anything is unclear. For a change that needs a design choice, open an issue first. The answer becomes a file in `decisions/`, so the reason stays in the repo. The [roadmap](docs/status.md#roadmap) says what is planned.

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).

## Where things live

| To change | Look in |
| --- | --- |
| What the tool prints | `src/texts.ts` for the sentences, `src/cli.ts` for the commands |
| A default value | `src/defaults.ts` |
| Who decides a question | `src/routing.ts` |
| What happens when someone asks or answers | `src/engine.ts`, the only module with workflow logic |
| How `NOTMYCALL.yml` is read | `src/config.ts`, then `npm run schema` to write `schema/` again |
| How decision files are read and written | `src/decisions.ts` |
| How specs and ADRs are read | `src/sources.ts`, on top of `src/markdown.ts` |
| What specs and ADRs say about a question | `src/passages.ts`, called through `src/consult.ts` |
| The document a question completes, and whether it says the answer | `src/origin.ts`, `src/completion.ts` |
| What specs and ADRs leave open | `src/gaps.ts` |
| The ADR drafted from a decision | `src/adr-draft.ts` |
| How earlier decisions are found | `src/search.ts` |
| The MCP tools | `src/mcp.ts` for the server, `src/results.ts` for what it returns |
| `init` and `doctor` | `src/init.ts` |
| `ci` | `src/ci.ts` |
| `why`, `log` and `diff` | `src/history.ts` |
| Slack and the inbox | `src/transports/` |
| Agent deciders | `src/agents/`, `src/adapters.ts` for the commands they run, `src/trust.ts` for the approval |
| The local page | `src/ui/` and `ui/` |
| The sample project behind the README and `npm run demo` | `examples/loaf/` |

A change to a file format also needs [PROTOCOL.md](PROTOCOL.md) and a fixture in `conformance/`.

Two rules hold everywhere:

- **Pass in the repo path and the current time.** Then the tests never sleep, open a connection or touch your real repos.
- **Use the same example people.** priya is product, alex is the tech lead, then sam and jordan.

## Commits

- **One logical change per commit,** with its tests and docs. A subject that needs "and" is two commits.
- **Every commit passes the typecheck and the tests,** so `git bisect` works and any commit can be reverted alone.
- **The subject reads `type(scope): subject`,** such as `fix(routing): match a dotfile`. The types are `feat`, `fix`, `test`, `docs`, `refactor`, `perf`, `build`, `ci` and `chore`. The scope is the module.
- **Write it as a command,** in lower case after the colon, with no period at the end and at most 72 characters.
- **Use plain ASCII.**
- **Add a body only when the subject does not say why the change exists.** One or two sentences are enough.
- **Fold in your own fixes** with `git commit --fixup` and `git rebase -i --autosquash main`, so the history has no "fix lint".
- **Trailers are welcome,** also to credit a tool or a model.

## Write a transport in one file

A transport delivers a question and reads the answer back. Open an issue with the New transport template to talk it through first.

It implements `Transport` in `src/types.ts`:

- **`post`** sends the question. It may return a reference, such as a message id, which `poll` finds in `ticket.ref`.
- **`poll`** is called again and again. It returns `null` until the decider answers, and then the latest answer. It ignores an answer from anyone else.
- **`confirm`** is optional and tells the decider that the answer was recorded.

This one posts each question to a web service as JSON. It would be `src/transports/webhook.ts`:

<details>
<summary>The code, about 40 lines</summary>

```ts
import type { Answer, Ticket, Transport } from '../types.js';

interface Reply {
  option?: number;
  text?: string;
  by: string;
  at: string;
}

export class WebhookTransport implements Transport {
  readonly name = 'webhook';
  private readonly url: string;
  private readonly fetch: typeof globalThis.fetch;

  constructor(url: string, fetch = globalThis.fetch) {
    this.url = url;
    this.fetch = fetch;
  }

  async post(ticket: Ticket): Promise<undefined> {
    const response = await this.fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: ticket.id, question: ticket.question, options: ticket.options ?? [] }),
    });
    if (!response.ok) throw new Error(`${this.url} answered ${response.status}`);
  }

  async poll(ticket: Ticket): Promise<Answer | null> {
    const response = await this.fetch(`${this.url}/${ticket.id}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${this.url}/${ticket.id} answered ${response.status}`);
    const reply = (await response.json()) as Reply;
    return reply.by === ticket.decider ? { ...reply, via: 'reply' } : null;
  }
}
```

</details>

Take the network as an argument, like `fetch` here, so the tests can pass a fake. Test it in `test/transports/webhook.test.ts`, in the style of `local.test.ts`. For a complete transport, read `src/transports/slack.ts` and its fake client in `test/transports/fake-slack.ts`.

`test/contributing.test.ts` compiles and runs this example, so it stays correct.
