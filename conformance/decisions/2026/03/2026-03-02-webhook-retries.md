---
id: 2026-03-02-webhook-retries
status: assumed
question: Retry failed webhooks three or five times?
decision: Three
decided_by: cto
accountable: alex
decided_at: 2026-03-02T10:14:03Z
via: agent-decider
awaiting: alex
assumed_by: cto
assumed_option: 1
reason: ADR 7 caps retries at three, and the provider deduplicates for 24 hours.
confidence: 0.85
kind: architecture
paths: [app/billing/retry.rb]
priority: blocking
asked_by: dev-2
asked_at: 2026-03-02T10:13:41Z
options:
  - Three
  - Five
x-ticket: PAY-118
---

# Retry failed webhooks three or five times?

**Decision:** Three
Assumed by the agent on 2026-03-02. Waiting for alex to confirm. Kind: architecture.

## Options

1. Three (the agent assumed this)
2. Five
