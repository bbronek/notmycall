# 8. Keep money as integer cents

Date: 2025-07-01

## Status

Accepted

Amends [3. Use Postgres for all data](0003-use-postgres-for-all-data.md)

## Context

A rounding error of one cent made 14 invoices differ from the payment provider in June.

## Decision

Every amount of money is an integer number of cents with its currency next to it, in the database, in the API and in the code. Floats and the money type of Postgres are not used. Tax is rounded per line, half up.

## Consequences

Sums are exact. Every screen has to format amounts.
