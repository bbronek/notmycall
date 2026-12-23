# 7. Render pages on the server

Date: 2025-06-11

## Status

Accepted

## Context

Most visitors come from search engines on slow phones. A single-page application would need its own build, router and state library.

## Decision

Pages are rendered on the server, with small islands of JavaScript where a page needs to react at once, such as the cart. We do not adopt React or another single-page framework for the shop.

## Consequences

The first page is fast and indexable. Rich screens such as the bundle builder take more care.
