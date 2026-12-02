# Inbox review Implementation Plan

**Goal:** Counts, bulk link and ignore, skip and undo in the inbox (issue #81).

**Spec:** docs/superpowers/specs/2026-12-02-inbox-review-design.md

## Global Constraints

- No schema change; production data is never reset.
- UI copy in pt-BR, everything else in English; every top-level Go declaration has a doc comment.
- Bulk routes run in one database transaction and call `Mutated` only when something changed.

## Review Focus

- A suggested match whose transaction was linked to another line in the meantime: skipped, not a 409 for the whole batch.
- Restore with ids from another wallet or lines that are accepted or matched: nothing changes for them.
- Undo after the list refreshed: the restored line shows up again and can be decided.
- Skipping past the end of the list wraps to the first undecided line; skipping the only line left closes the sheet.

## Task 1: server routes

Files: `internal/api/bank/inbox.go`, `routes.go`, `inbox_test.go`.

Tests first: `TestMatchSuggestedLinksEveryLookAlike`, `TestMatchSuggestedSkipsATransactionAlreadyLinked`, `TestIgnoreUnsuggestedLeavesSuggestedLines`, `TestRestoreBringsIgnoredLinesBack` (other wallet, accepted lines and over 1000 ids are covered here), and a reader gets 403 on all three. Then the handlers `matchSuggested`, `ignoreUnsuggested` and `restoreInboxItems`.

## Task 2: web

Files: `web/src/pages/Inbox.tsx`, `web/src/features/inbox/InboxSheet.tsx`, their tests.

Tests first: the summary counts, each bulk button calls its route after confirming, undo after a bulk ignore posts the returned ids to restore, "Faltam 3 linhas", Pular moves on without a request, Ignorar shows Desfazer and undoing posts the id, and the accept notice names the month (card and non-card).

## Task 3: checks and docs

Run the full Go and web checks and the e2e. Update docs/bank-import.md (the line that says ignored lines never come back) and record the decision in docs/decisions.md.
