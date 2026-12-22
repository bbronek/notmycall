# Answer from chat

Answer your agent's questions in Slack or Discord. There are two ways, so pick one per repo. [Install notmycall](setup.md) first.

| | Slack, built in | Slack or Discord, through your agent |
| --- | --- | --- |
| Who posts and reads | notmycall, with a bot token | Your agent, with a chat MCP server you connected to it |
| How you answer | Tap a number, or reply in the thread | Reply in the channel |
| Is the author checked | Yes. Only the decider's Slack account counts. | No. notmycall records the person the agent names. |
| What you set up | A Slack app and `NOTMYCALL.yml` | Your agent's MCP settings |

> [!NOTE]
> Nobody has tried either way in a real workspace yet, only in tests. If you do, [tell us how it went](https://github.com/bbronek/notmycall/issues).

## Slack, built in

Each question is one message in your team's channel. It mentions only the person who decides, numbers the options and says why the question went to them. Text from the agent is escaped, so a question can never mention anyone else or ping the whole channel.

- **Tap a number** to pick that option. If you tapped the wrong one, remove it within 20 seconds.
- **Reply in the thread** with a number, with `decide: 2` and a note, or with `decide:` and an answer in your own words. Any other reply is discussion and decides nothing.

The bot then replies with the decision file and adds a lock reaction. After that the thread is not read, so use `notmycall answer` to change the decision.

### Set it up once per team

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**, and paste [`slack/manifest.yml`](../slack/manifest.yml). It asks to post, react and read the channel, and needs no public URL. You can use [`assets/icon.png`](../assets/icon.png) as the icon.
2. Install the app to your workspace, copy its **Bot User OAuth Token**, and invite the app to your channel.
3. Add the channel ID and each person's Slack member ID to `NOTMYCALL.yml`, as below. The channel ID is at the bottom of the channel details. **Copy member ID** is in the menu of each profile.
4. Set `SLACK_BOT_TOKEN` to the token in the environment you start your agent from. notmycall reads it from there only, so never write it into a file you commit. While it is set, a question asked in any repo with `notify.via: slack` goes to the channel that repo names, if the bot is in it.
5. Run `notmycall doctor`. It asks Slack whether the bot can read the channel, and says what to fix if it cannot.

```yaml
version: 1

people:
  priya: { name: Priya, email: priya@example.com, role: product, slack: U012ABCDEF }
  alex: { name: Alex, email: alex@example.com, role: tech-lead, slack: U045GHIJKL }

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]

default: alex

notify:
  via: slack
  slack:
    channel: C0123456789
```

```console
$ notmycall validate
NOTMYCALL.yml is valid.
```

### Keep answers coming in

notmycall reads Slack while an agent uses its tools, and every minute while a blocking or urgent question is open. With no agent running, keep `notmycall sync --watch` open in a terminal, or run `notmycall sync` on a schedule. `--commit` commits each decision it records.

### When Slack fails

If Slack is down or refuses the token, a can-wait question is still recorded as an assumption and sent later. A blocking or urgent one is refused with the cause, so the agent stops and tells you.

If `doctor` passes in your shell but the agent gets a refusal that names `SLACK_BOT_TOKEN`, forward the variable in that agent's MCP settings. Which agents pass it on by themselves is not tested yet.

## Slack or Discord, through your agent

Your agent posts the question with its own chat server and saves the reply. notmycall only says who decides and keeps the answer.

Paste this to your agent, or add it to `AGENTS.md`, with your channel's name:

```text
When you meet a decision that is not yours, ask it in #decisions:
1. Call find_decision with the topic and the paths. If it is already decided, follow that and stop.
2. Call who_decides with the kind and the paths, to learn whose call it is.
3. Post the question in #decisions with your chat tools. Mention that person, number the options and say which one you recommend.
4. Wait for that person's own reply. A reply from anyone else is discussion.
5. Call record_decision with the question, their answer, said_by set to the decider that who_decides returned, and a link to their message in context.
Do not call ask_decider for the same question, and never record an answer nobody gave.
```

Know the limits:

- **Nobody checks who answered.** You have only the agent's word, and anyone in the channel can write there. `ci` lists these decisions apart, so check them in the diff before you merge.
- **Other agents cannot see a question while it waits.** A second agent may ask it again.
- **`ask_decider` opens a second copy.** If the agent called it anyway, `record_decision` does not close that question. Close it from a shell: `notmycall answer <id> <number or text> --as priya --note "Said in #decisions"`.

Next: [check decisions before merge](teams.md#check-decisions-before-merge).
