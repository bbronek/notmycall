# Loaf, a sample project

Loaf sells bread by subscription. It does not exist: its people, code and decisions are samples, so you can see notmycall work without touching a repo of yours.

In a clone of notmycall, with Node.js 22 or newer and git:

```bash
npm ci
npm run demo
```

It takes about a minute. An agent asks a question that you answer, a second agent gets your answer, and `why` explains a strange line of code. All of it happens in a temporary folder that is deleted at the end. Your home folder and git config are neither read nor changed.

- [`project/NOTMYCALL.yml`](project/NOTMYCALL.yml) says who decides what.
- [`project/decisions/`](project/decisions) holds five answers, each a file you can read here.
- [`project.mjs`](project.mjs) builds the git history that `why` follows.
