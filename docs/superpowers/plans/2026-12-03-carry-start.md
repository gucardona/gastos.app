# Carry start Implementation Plan

**Goal:** Pick the month the balance carries from, defaulting to the wallet's first month with data (issue #89).

**Spec:** docs/superpowers/specs/2026-12-03-carry-start-design.md

## Global Constraints

- Schema changes only through a new migration; production data is never reset.
- UI copy in pt-BR, everything else in English; every top-level Go declaration has a doc comment.

## Review Focus

- A wallet with no transactions and `'first'` carries 0, not null.
- A month before the resolved start: null.
- `carryFrom` rejects anything but `'first'` or a real month.
- A wallet turned off before the migration stays off.

## Task 1: server

Files: `internal/db/migrations/0012_carry_from_first.sql`, `internal/db/db.go`, `internal/api/wallet/wallet.go`, `internal/api/auth/signup.go`, `internal/api/ledger/summary.go`, their tests.

Tests first: a new wallet answers `carryFrom: "first"`; PATCH `carryFrom` takes a month or `"first"` and refuses `"2026-13"` and `"x"`; off then `carryBalance: true` gives `"first"`; `firstMonth` is the first transaction's month; the summary carries from the first month under `"first"`, 0 without data, and from the picked month otherwise; the v4 upgrade ends with `carry_from = 'first'`.

## Task 2: web

Files: `web/src/api/types.ts`, `web/src/pages/settings/WalletSection.tsx` and its test.

Tests first: the start row shows "Desde o primeiro lançamento" or the month; picking a month sends `{ carryFrom: "2026-10" }`; the list runs from `firstMonth` to the current month; the row is hidden when the carry is off.

## Task 3: checks and docs

Full Go and web checks and e2e; rollback step in docs/assistant.md; decision in docs/decisions.md.
