# Carry the month's balance into the next

Issue: #85. Size: small. Approved by Gustavo in chat on 2026-12-03 ("pode seguir").

## Why

A surplus of R$ 200 in one month should count in the next, and a deficit too. Gustavo wants both numbers: the month's own balance and the balance with the months before it.

Non-goals: picking the start month by hand, carrying in the reports or the assistant.

## Approaches

1. **A computed carry with a start month on the wallet** (chosen). A wallet setting, off by default. Turning it on stores the current month as the start; the summary sums the realized balance of every month from the start up to the one before the shown month. Editing a past month moves every later total.
2. **A carry transaction posted each month** ("Sobra de outubro"). Goes stale whenever a past month is edited, and needs a job to post it. Rejected.
3. **Accumulate from the wallet's first transaction.** Wrong forever when the first months are incomplete. Rejected in favor of a toggle (Gustavo's call).

## Server

- Migration `0010_carry_from.sql`: `ALTER TABLE wallets ADD COLUMN carry_from TEXT` (`YYYY-MM`, NULL = off). Existing wallets keep NULL, so nothing changes for them.
- The wallet DTO gains `carryFrom` (string or null). `PATCH /api/wallets/{id}` (owner, like splitting) takes `carryBalance`: `true` sets `carry_from` to the current month in the app's time zone when it is NULL (turning it on twice keeps the first start); `false` sets NULL.
- `GET /summary?month=` gains `carriedCents`: null when the setting is off or the month is before the start; otherwise income minus expense of the months from `carry_from` up to the one before `month`, realized only (dated, or on a card due, up to today), like the month's own totals.

## Web

- Wallet settings: a switch "Levar o saldo para o mês seguinte", owner only, with a line explaining it starts this month.
- Overview hero: under "Saldo do mês", when `carriedCents` is not null, "Acumulado: R$ X", followed by "(R$ Y vindo dos meses anteriores)" when Y is not zero. Red when negative. The end-of-month forecast line also shows the accumulated forecast.
