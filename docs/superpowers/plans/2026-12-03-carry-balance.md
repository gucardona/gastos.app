# Carry balance Implementation Plan

**Goal:** A wallet setting that carries each month's balance into the next (issue #85).

**Spec:** docs/superpowers/specs/2026-12-03-carry-balance-design.md

## Global Constraints

- Schema changes only through a new migration; production data is never reset.
- UI copy in pt-BR, everything else in English; every top-level Go declaration has a doc comment.
- Money is int64 cents.

## Review Focus

- A wallet with the setting off answers `carriedCents: null` and the Overview looks as before.
- A month before the start month: null. The start month itself: 0.
- A card purchase counts in its invoice's month, and only what is realized by today counts.
- Turning the setting on twice keeps the first start month.

## Task 1: server

Files: `internal/db/migrations/0010_carry_from.sql`, `internal/api/wallet/wallet.go`, `internal/api/ledger/summary.go`, their tests.

Tests first: PATCH `carryBalance` true stores the current month and returns `carryFrom`, true again keeps it, false clears it, a reader or editor gets 403 (the route is owner only already); the summary's `carriedCents` is null when off and before the start, 0 in the start month, and the realized balance of the months between start and the shown month, card purchases in their invoice month.

## Task 2: web

Files: `web/src/api/types.ts`, `web/src/pages/settings/WalletSection.tsx`, `web/src/pages/Overview.tsx`, test fixtures and tests.

Tests first: the switch sends `{ carryBalance: true }`; the Overview shows "Acumulado" only when `carriedCents` is not null, the "vindo dos meses anteriores" part only when it is not zero, and the accumulated forecast.

## Task 3: checks and docs

Full Go and web checks and e2e; record the decision in docs/decisions.md.
