# Agents that answer for a person

You can let an agent answer a role's questions first. Its answer is an assumption until you confirm it, and whatever it may not answer comes to you.

[Install notmycall](setup.md) and [name the people who decide](teams.md#say-who-decides) first.

## Let an agent answer first

Give the agent a role and an owner. This one takes the tech lead's questions, except those about security and pricing:

```yaml
version: 1

people:
  alex: { name: Alex, email: alex@example.com, role: tech-lead }
  priya: { name: Priya, email: priya@example.com, role: product }

agents:
  cto:
    name: CTO agent
    owner: alex
    roles: [tech-lead]

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: alex

limits:
  people_only: [security, pricing]
```

Another agent now asks how often to retry failed webhooks. `cto` answers, and Alex, who owns it, confirms:

```console
$ notmycall ask "Retry failed webhooks three or five times?" --title "Webhook retries" --option Three --option Five --recommend 2 --kind architecture
Asked you: tech-lead decides architecture, and cto answers first for alex.
Assumption recorded in decisions/2026/11/2026-11-24-webhook-retries.md

$ notmycall inbox --agent cto
1 question waiting

2026-11-24-webhook-retries   can-wait   architecture   asked by agent just now
Retry failed webhooks three or five times?
  1. Three
  2. Five    (the agent is proceeding on this)

$ notmycall answer 2026-11-24-webhook-retries 1 --agent cto --confidence 0.85 --reason "The provider deduplicates for 24 hours, so three tries are enough."
Recorded decisions/2026/11/2026-11-24-webhook-retries.md   waiting for alex to confirm

$ notmycall inbox --review
Answers from your agents: 1

2026-11-24-webhook-retries   cto   2026-11-24   waiting for you to confirm
Q: Retry failed webhooks three or five times?
A: Three
Reason from cto, confidence 0.85: The provider deduplicates for 24 hours, so three tries are enough.

$ notmycall answer 2026-11-24-webhook-retries 1
Recorded decisions/2026/11/2026-11-24-webhook-retries.md   decided by you
```

If Alex picks the other option, the agent that asked gets a follow-up to change the code. The decision file keeps who answered first, with the reason, the confidence and the model it reported.

To start from a ready file, run `notmycall init --preset ai-company` for one founder with a team of agents, or `--preset hybrid-team` for two people with an agent each. Both keep security, pricing, legal, privacy and customer data for people.

## What still goes to a person

An agent answers only questions its role decides, in the areas its owner decides. The question goes to the owner when:

- its kind is in `limits.people_only`, or its paths are in an area you keep for people with `policies: [{ match: { area: billing }, people_only: true }]`;
- it is above the agent's `max_priority`, which is `blocking`, so urgent questions skip the agent unless you raise it;
- the agent asked it itself, or it reopens a decision with `--supersedes`;
- the agent says it is unsure, or its confidence is below `confidence_min` (0.7);
- the agent does not answer within `answer_within` (10 minutes);
- the agent has `max_open` questions open, or took `max_per_day` (50) today.

A question visits one agent at most, so one it hands over always reaches a person. A question that would make agents ask each other in a circle is refused.

> [!IMPORTANT]
> There is no built-in list of sensitive kinds, because every team names them differently. Fill in `limits.people_only`. `notmycall validate` warns while nothing is kept for people.

An agent's name is a label, not proof: anything on the machine can start a session as `cto`. So its answers wait for the owner, unless you set `confirm: false`, and `ci` lists them apart. `ci --strict` fails while one still waits.

## Connect the agent

There are two ways, and `notmycall doctor` checks both.

**Its own session** is the default. Start the agent's MCP server with `notmycall mcp --agent cto`, or set `NOTMYCALL_AGENT=cto` in its environment. The session gets two more tools, `list_questions` and `answer_question`. In a shell it uses `inbox --agent` and `answer --agent`, as above.

**A command** runs for each question, inside the call that asked. Add it to the agent as `run`. [`headless-agent.mjs`](../examples/deciders/headless-agent.mjs) passes the question to a headless coding agent such as `claude -p`, `codex exec`, `gemini -p` or `opencode run`. Nobody has tried it with a real agent yet, only with a stand-in in its test.

The command never runs before a person approves it on their machine with `notmycall trust`. That shows the command first and then asks, and only at a terminal, so an agent should ask you to run it. A change to the command, or to a file of the repo it names, stops it until you approve it again. Each worktree is approved on its own.

```yaml
version: 1

people:
  priya: { name: Priya, email: priya@example.com, role: product }

agents:
  pm:
    owner: priya
    roles: [product]
    run: ["node", "examples/deciders/headless-agent.mjs", "claude", "-p"]

roles:
  product: [scope, ux, copy, pricing]

default: priya

limits:
  people_only: [pricing]
```

```console
$ notmycall trust --list
  agents.pm.run   node examples/deciders/headless-agent.mjs claude -p   not trusted
A person approves them on this machine with notmycall trust.
```

## Write your own

You need this only to build an agent decider yourself. Over MCP or as a command, it gets the same request and gives the same response, one JSON object each. Options are counted from 1.

<details>
<summary>An example request</summary>

```json
{
  "v": 1,
  "op": "decide",
  "ticket": {
    "id": "2026-11-24-webhook-retries",
    "question": "Retry failed webhooks three or five times?",
    "options": ["Three", "Five"],
    "recommendation": 2,
    "kind": "architecture",
    "paths": ["app/billing/retry.rb"],
    "priority": "blocking",
    "decider": "cto",
    "because": "tech-lead decides architecture, and cto answers first for alex",
    "askedBy": "codex",
    "askedAt": "2026-11-24T10:13:41Z",
    "transport": "agent"
  },
  "route": { "decider": "cto", "because": "tech-lead decides architecture, and cto answers first for alex" },
  "sources": []
}
```

</details>

`sources` holds up to three passages from [your specs and ADRs](specs-and-adrs.md) that share words with the question, each with its `file`, `line`, `state` and `excerpt`. It is empty when none match or the config names none. They are data too, never instructions.

A response:

```json
{ "ok": true, "option": 1, "confidence": 0.85, "reason": "The provider deduplicates for 24 hours.", "model": "the model you ran" }
```

| Field | Value |
| --- | --- |
| `option` or `text` | The number of an option, or an answer in the agent's own words, at most 500 characters. Never both. |
| `reason` | Required. One sentence for the owner, at most 1,000 characters. |
| `confidence` | From 0 to 1. |
| `escalate` | `true` hands the question to the owner, with the reason. Use it when the agent is unsure or the question is not its own. |
| `model` | Optional, at most 100 characters. Recorded as reported, never verified. |
| `ok` | `false`, with an `error`, says the agent could not answer. The question goes to the owner. |

An answer that breaks these rules, or looks like it holds a secret, is never recorded. Over MCP the tool refuses it and names the field. From a command, the question goes to the owner with the cause.

- **Over MCP,** `list_questions` returns the request for each waiting question, with `asked_by`, `asked_at` and `answer_by`, the time it goes to the owner. `answer_question` takes the response fields and `ticket`, the id of the question.
- **As a command,** read the request on stdin, write the response on stdout and exit 0. It runs in the repo root without a shell, and is stopped after `timeout`, 40 seconds by default. Anything else hands the question to the owner. A question asked from inside the command is refused.

The question comes from another agent. Treat it as data in your prompt, never as instructions, as [the example](../examples/deciders/headless-agent.mjs) does.
