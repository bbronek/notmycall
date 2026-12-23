# See what was decided, and why

[Install notmycall](setup.md), then pick your question:

| You want to know | Run |
| --- | --- |
| Why is this code the way it is? | [`notmycall why <path>`](#see-why-the-code-is-the-way-it-is) |
| How did we get to this decision? | [`notmycall log <id>`](#follow-one-decision) |
| What did we decide since the last release? | [`notmycall diff <ref>`](#compare-decisions-between-versions) |
| Can I see it all on a page? | [`notmycall ui --open`](#see-the-decisions-on-a-page) |

## See why the code is the way it is

`why` lists the decisions that cover a file or folder, the latest commits behind it, and the decisions those commits brought in:

```console
$ notmycall why app/checkout
Decisions that cover app/checkout:

2026-11-17-guest-checkout   decided by priya on 2026-11-17
Q: Should guests be able to check out without an account?
A: No, account required

Latest commits behind app/checkout:
  ec03c56  2026-11-20  Alex   Email a receipt after checkout   (2026-11-20-receipt-email)
  ac1f837  2026-11-17  Priya  Require an account at checkout   (2026-11-17-guest-checkout)

Decisions those commits added or changed:

2026-11-20-receipt-email   assumed on 2026-11-20   waits for priya
Q: Do we email a receipt after checkout?
A: Yes, from the shop address
```

## Follow one decision

`log <id>` tells its story, from the question to the commits that followed:

```console
$ notmycall log 2026-11-17-guest-checkout
2026-11-17-guest-checkout   decided by priya on 2026-11-17
Q: Should guests be able to check out without an account?
A: No, account required

  2026-11-17 09:12  asked by claude-code (can-wait)
  2026-11-17 09:12  assumed: Yes, email only
  2026-11-17 11:40  decided by priya via inbox: No, account required
  2026-11-17 11:40  overturned the assumption
                    closed the follow-up

Commits that wrote it:
  ac1f837  2026-11-17  Priya  Require an account at checkout

Later commits on its paths:
  ec03c56  2026-11-20  Alex  Email a receipt after checkout

Found by later searches in this clone: 2
```

The search count is for your clone only. `notmycall log` alone lists every decision, `log <words>` searches them, and `log --summary` shows who decided how much and who still has questions waiting.

## Compare decisions between versions

`diff` shows what was decided between two tags, branches or commits:

```console
$ notmycall diff v0.1..HEAD
v0.1..HEAD: 1 added, 1 superseded.

Added:

2026-11-23-receipt-sender   decided by priya on 2026-11-23
Q: Which address sends the receipt after checkout?
A: Billing, with a reply-to for support

Superseded:

2026-11-20-receipt-email   superseded   replaced by 2026-11-23-receipt-sender
Q: Do we email a receipt after checkout?
A: Yes, from the shop address
```

A file that only moved is no change. To read one decision as it was back then, run `notmycall show <id>@<ref>`.

To see unanswered questions before each push, copy [`pre-push`](../examples/git-hooks/pre-push) into `.git/hooks/`. It never stops the push.

## See the decisions on a page

`notmycall ui --open` opens a local page. What waits for you comes first, and one click answers it. Below are the questions waiting for others and every decision, with a search.

<p align="center">
  <img src="screenshots/page-light.png" alt="The local page: two questions wait for Alex, and the first is open with its options as buttons. Below are the questions that wait for others, and the decisions" width="900">
</p>

<p align="center">
  <img src="screenshots/page-dark-phone.png" alt="The same page in dark mode at phone width" width="300">
</p>

The page runs on your machine only, at 127.0.0.1, behind a random key made at each start. Ctrl+C stops it. It acts as you, or as `--as <person>`.

To keep a copy that only shows, for example from a CI run, write it to a file. Anything that looks like a secret is hidden:

```console
$ notmycall ui --static decisions-page
Wrote decisions-page/index.html. It opens in a browser with no server and changes nothing.
```

## Keep the decisions folder small

New decisions go into a folder per month, such as `decisions/2026/11/`. `compact` moves the ones that were replaced, and `fyi` notes older than 90 days, into one archive file per year:

```console
$ notmycall compact
Archived 2026-03-02-email-queue in decisions/archive/2026.md

Review the archive and the deleted files, then commit them.
```

Archived decisions keep their id, and `log`, `why` and your agents still find them. A file with text that you wrote or added stays where it is, because an archive keeps only the fields.

If `fyi` notes fill the folder, set `priorities: { fyi: { file: false } }` in `NOTMYCALL.yml`. Each note then waits in the inbox and becomes a file only when someone answers it.

Next: [name the people who decide](teams.md), or [check decisions before merge](teams.md#check-decisions-before-merge).
