# Host in one European region

* Status: accepted
* Deciders: Alex, Jordan
* Date: 2025-10-14

Technical Story: the data protection review of September

## Context and Problem Statement

Customers are in the EU, and two large ones ask where their data is kept. Do we run in one region or in several?

## Decision Drivers

* Personal data must not leave the EU
* A small team runs the platform

## Considered Options

* One region, Frankfurt
* Two regions, active and passive

## Decision Outcome

Chosen option: "One region, Frankfurt", because the shop can be down for an hour without lasting harm. Backups are copied to Paris every night and kept for 35 days. A restore is rehearsed every quarter.

### Negative Consequences

* A regional outage takes the shop down.
