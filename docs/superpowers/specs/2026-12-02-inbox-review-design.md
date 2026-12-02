# Inbox review: counts, bulk actions, skip and undo

Issue: #81. Size: medium. Approved by Gustavo in chat on 2026-12-02 ("pode seguir como achar o mais interessante").

## Why

A person imported a card statement to check whether every purchase had been typed in. The request log shows what went wrong:

- The card purchase they accepted counted in the December invoice while they looked at November, so it seemed nothing happened.
- 101 lines were ignored and 20 linked in about a minute. After each decision the sheet opens the next line with the buttons in the same place. The second button is "Ignorar" on a line with no look-alike and "É este lançamento" on a line with one. Repeated taps decided lines nobody read.
- There is no way to move on without deciding, no total and no undo for "Ignorar".

Goal: reviewing a statement is safe to do quickly, and every decision says what it did.

Non-goals: no schema change, no change to how lines are imported, matched or suggested, no undo for accept or link (accept already produces a transaction that can be deleted with undo).

## Approaches

1. **Client only.** Bulk actions as loops of the existing single-line calls; undo as nothing. Many requests, partial failures half-applied, and ignore stays final. Rejected.
2. **Bulk routes plus a restore route** (chosen). Two bulk routes run in one database transaction each, like the existing accept-suggested. One restore route moves ignored lines back to pending, and it serves both single and bulk undo.
3. **Soft "skipped" status on the server.** Skipping is a view concern; storing it adds a status every query has to know about. Rejected.

## Server (internal/api/bank)

- `POST /inbox/match-suggested` (editor): links every pending line that has a suggested match to that transaction, when the transaction still exists in the wallet and no other line is linked to it. Answers `{"matched": n}`. One database transaction.
- `POST /inbox/ignore-unsuggested` (editor): ignores every pending line with neither a suggested category nor a suggested match. Answers `{"ignored": [ids]}` so the client can undo exactly those.
- `POST /inbox/restore` (editor), body `{"ids": [..]}`: moves the wallet's ignored lines among those ids back to pending. Lines of another wallet or in another status are left alone. At most 1000 ids. Answers `{"restored": n}`.

All three take `{"ids": [..]}`, at most 5000. The two bulk routes act only on those ids: the lines the person saw counted, so a statement imported by someone else before they confirm is never touched (architect review). All three notify the wallet like the other inbox routes (`Mutated`).

## Web

- Inbox page: a summary line, "N linhas para revisar", followed by how many look like a transaction already typed in, how many have a suggested category and how many have no suggestion, when there are any. Bulk buttons, each a `ConfirmButton`: "Ligar N a lançamentos já feitos", "Aceitar N sugeridas" (exists), "Ignorar N sem sugestão". Each toast says how many lines the server actually changed. Ignoring in bulk shows a toast with "Desfazer".
- Sheet: under the amount it says how many lines are left, "Faltam N linhas" (builder call: "Linha X de N" jumps around when lines are skipped or decided elsewhere, a count of what is left does not). Button order: Aceitar, É este lançamento (when there is one), Pular, Ignorar. "Pular" goes to the next line without deciding. "Ignorar" is always last. While the sheet goes on, a "Desfazer" button beside its notice (outside the buttons, so none of them moves) restores the lines ignored in the sheet one by one, newest first; after the last line the toast carries "Desfazer" for all of them. On a phone the sheet is anchored to the bottom, so the last buttons, Pular and Ignorar, stay in place whatever appears above them.
- After accepting, the notice names the month the transaction counts in: "Lançado na fatura que vence em dezembro" for a card, "Lançado em novembro" otherwise, with the year when it is not the current one.

## Left to the builder

Copy details beyond the strings above, and styling within the existing classes.
