# Pick the month the balance carries from

Issue: #89. Size: small. Approved by Gustavo in chat on 2026-12-03 ("parece correto").

## Why

Since #87 every wallet carries its balance from 2026-12, so the history before it is left out. Gustavo wants the accumulated balance to include the wallet's history by default, and to be able to move the start when the first months are incomplete.

Non-goals: carrying in the reports or the assistant.

## Approaches

1. **A "first" start that follows the data** (chosen). `carry_from` takes `'first'`, read at query time as the wallet's first month with a transaction, so an older import moves the start back on its own.
2. **Store the first month once.** Simpler to read, but goes stale when older data is imported later. Rejected.

## Server

- `wallets.carry_from` holds `'first'`, a month (`YYYY-MM`) or NULL (off).
- Migration `0012_carry_from_first.sql`: wallets on the `2026-12` default of #87 move to `'first'`. Rolling back to 11 sets them back to `2026-12`.
- New wallets start with `'first'`. `PATCH /api/wallets/{id}` (owner) takes `carryFrom`, `'first'` or a valid month, which also turns the carry on; `carryBalance: true` turns it on with `'first'` when it is off.
- The wallet DTO gains `firstMonth`, the month of its first transaction or null.
- The summary's `carriedCents` resolves `'first'` to the first month with a transaction (the shown month when there is none, so it is 0) and is otherwise unchanged. Changing the start changes every month's carry, since nothing is stored.

## Web

In Ajustes > Carteira, under the switch, while it is on: a row "Acumular a partir de" showing the start, which opens a list: "Desde o primeiro lançamento" and each month from the first month with data to the current one, newest first. Owner only.
