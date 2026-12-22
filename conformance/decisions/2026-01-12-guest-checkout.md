---
id: 2026-01-12-guest-checkout
status: decided
question: Should guests be able to check out without an account?
decision: No, account required.
note: B2B only, we need the VAT ID.
decided_by: priya
decided_at: 2026-01-12T10:24:10Z
via: slack-reaction
evidence: https://acme.slack.com/archives/C0123456789/p1799748581000100
kind: scope
areas: [checkout]
paths: [app/checkout/cart.rb]
priority: can-wait
asked_by: dev-1
asked_at: 2026-01-12T10:09:41Z
options:
  - Yes, email only
  - No, account required
chosen_option: 2
assumed_option: 1
overturned: true
follow_up: open
supersedes: 2025-11-03-guest-checkout
context: The cart requires a signed-in user today. Guest checkout would need an email-only order.
---

# Should guests be able to check out without an account?

**Decision:** No, account required.
Decided by priya on 2026-01-12 via Slack. Kind: scope. Area: checkout.

## Options

1. Yes, email only (the agent assumed this)
2. No, account required (chosen)

## Note from priya

B2B only, we need the VAT ID.

## Context from the agent

The cart requires a signed-in user today. Guest checkout would need an email-only order.
