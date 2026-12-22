---
id: 2027-03-02-webhook-retries
status: assumed
question: Retry failed webhooks three or five times?
decision: Three
decided_by: cto
accountable: alex
decided_at: 2027-03-02T10:14:03Z
via: agent-decider
awaiting: alex
assumed_by: cto
assumed_option: 1
reason: ADR 7 caps retries at three, and the provider deduplicates for 24 hours.
confidence: 0.85
model: frontier-model-2
kind: architecture
paths: [app/billing/retry.rb]
priority: blocking
asked_by: dev-2
asked_at: 2027-03-02T10:13:41Z
options:
  - Three
  - Five
x-ticket: PAY-118
---

# Retry failed webhooks three or five times?

**Decision:** Three
