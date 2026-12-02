package bank_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"gastos/internal/api/apitest"
	"gastos/internal/api/ledger"
)

func TestAcceptTurnsALineIntoATransaction(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	var methods []apitest.PaymentMethod
	ana.Do("GET", ana.WPath("/payment-methods"), nil, 200, &methods)
	acc := newAccount(t, ana, "Conta")
	ana.Do("PUT", ana.WPath("/bank-accounts/%d", acc.ID), map[string]any{"name": "Conta", "paymentMethodId": methods[0].ID, "enabled": true}, 200, nil)
	apitest.ImportFile(t, ana, acc.ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")
	cat := categoryByName(t, ana, "expense", "Mercado")

	var tx ledger.Transaction
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": cat, "description": "Mercado do bairro"}, 201, &tx)
	if tx.Kind != "expense" || tx.AmountCents != 4890 || tx.Date != "2026-10-01" || tx.Description != "Mercado do bairro" ||
		tx.CategoryID != cat || tx.Source != "bank" || tx.PaidByUserID != ana.User.ID || tx.PaymentMethodID == nil || *tx.PaymentMethodID != methods[0].ID {
		t.Fatalf("transaction: %+v", tx)
	}
	// it is a real transaction now
	var list []ledger.Transaction
	ana.Do("GET", ana.WPath("/transactions?from=2026-10-01&to=2026-10-31"), nil, 200, &list)
	if len(list) != 1 || list[0].ID != tx.ID {
		t.Fatalf("transactions: %+v", list)
	}
	// and no longer pending; accepting twice is a conflict
	if n := len(pending(t, ana)); n != 2 {
		t.Fatalf("%d pending, want 2", n)
	}
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": cat}, 409, nil)
}

func TestAcceptAnIncomeLine(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "SALARIO")
	var tx ledger.Transaction
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": categoryByName(t, ana, "income", "Salário")}, 201, &tx)
	if tx.Kind != "income" || tx.AmountCents != 850000 || tx.Description != "CREDITO SALARIO" {
		t.Fatalf("transaction: %+v", tx)
	}
}

func TestAcceptValidationLeavesTheLinePending(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")

	// an income category for an expense line, and no category at all
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": categoryByName(t, ana, "income", "Salário")}, 400, nil)
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{}, 400, nil)
	if n := len(pending(t, ana)); n != 3 {
		t.Fatalf("%d pending, want 3: a refused accept must not consume the line", n)
	}
	var list []ledger.Transaction
	ana.Do("GET", ana.WPath("/transactions?from=2026-10-01&to=2026-10-31"), nil, 200, &list)
	if len(list) != 0 {
		t.Fatalf("a transaction was created anyway: %+v", list)
	}
}

func TestAcceptInASplittingWalletAppliesTheDefaultSplit(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	bia := app.Register("Bia", "bia@example.com")
	apitest.ShareWallet(ana, bia, "editor")
	ana.Do("PATCH", ana.WPath(""), map[string]any{"splittingEnabled": true}, 200, nil)
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")

	var tx ledger.Transaction
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": categoryByName(t, ana, "expense", "Mercado")}, 201, &tx)
	if len(tx.Splits) != 2 || tx.Splits[0].AmountCents+tx.Splits[1].AmountCents != 4890 {
		t.Fatalf("splits: %+v", tx.Splits)
	}
}

func TestIgnoreAndTheLineStaysGone(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	apitest.ImportFile(t, ana, acc.ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "UBER")

	ana.Do("POST", ana.WPath("/inbox/%d/ignore", item.ID), nil, 204, nil)
	ana.Do("POST", ana.WPath("/inbox/%d/ignore", item.ID), nil, 409, nil)
	if n := len(pending(t, ana)); n != 2 {
		t.Fatalf("%d pending, want 2", n)
	}
	// re-importing the file does not bring an ignored line back
	if got := apitest.ImportFile(t, ana, acc.ID, monthStatement, 200); got.Imported != 0 {
		t.Fatalf("re-import: %+v", got)
	}
	if n := len(pending(t, ana)); n != 2 {
		t.Fatalf("%d pending after re-import, want 2", n)
	}
}

func TestDeletingAnAcceptedTransactionDoesNotBringTheLineBack(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	apitest.ImportFile(t, ana, acc.ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")
	var tx ledger.Transaction
	ana.Do("POST", ana.WPath("/inbox/%d/accept", item.ID), map[string]any{"categoryId": categoryByName(t, ana, "expense", "Mercado")}, 201, &tx)
	ana.Do("DELETE", ana.WPath("/transactions/%d", tx.ID), nil, 204, nil)

	if got := apitest.ImportFile(t, ana, acc.ID, monthStatement, 200); got.Imported != 0 || got.Duplicates != 3 {
		t.Fatalf("re-import after deleting: %+v", got)
	}
	if findAny(pending(t, ana), "MERCADO") {
		t.Fatal("the deleted transaction's line came back to the inbox")
	}
}

func findAny(list []inboxItem, contains string) bool {
	for _, it := range list {
		if strings.Contains(it.Description, contains) {
			return true
		}
	}
	return false
}

func TestLinkALineToAnExistingTransaction(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	apitest.ImportFile(t, ana, acc.ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")

	var typed ledger.Transaction
	ana.Do("POST", ana.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": 4890, "description": "Mercado (digitado)", "categoryId": categoryByName(t, ana, "expense", "Mercado"), "date": "2026-10-01",
	}, 201, &typed)

	ana.Do("POST", ana.WPath("/inbox/%d/match", item.ID), map[string]any{"transactionId": typed.ID}, 204, nil)
	if findAny(pending(t, ana), "MERCADO") {
		t.Fatal("a linked line must leave the inbox")
	}
	var list []ledger.Transaction
	ana.Do("GET", ana.WPath("/transactions?from=2026-10-01&to=2026-10-31"), nil, 200, &list)
	if len(list) != 1 {
		t.Fatalf("linking must not create a second transaction: %+v", list)
	}

	// the same transaction cannot be linked to another line
	other := findByDescription(t, pending(t, ana), "UBER")
	ana.Do("POST", ana.WPath("/inbox/%d/match", other.ID), map[string]any{"transactionId": typed.ID}, 409, nil)
	// nor a transaction that does not exist, or from another wallet
	ana.Do("POST", ana.WPath("/inbox/%d/match", other.ID), map[string]any{"transactionId": 99999}, 404, nil)
	bia := app.Register("Bia", "bia@example.com")
	var biaTx ledger.Transaction
	bia.Do("POST", bia.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": 100, "description": "x", "categoryId": apitest.FirstCategory(t, bia, "expense"), "date": "2026-10-01",
	}, 201, &biaTx)
	ana.Do("POST", ana.WPath("/inbox/%d/match", other.ID), map[string]any{"transactionId": biaTx.ID}, 404, nil)
}

// ---- suggestions ----

func TestImportSuggestsAnExistingTransaction(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	var typed ledger.Transaction
	ana.Do("POST", ana.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": 4890, "description": "Mercado (digitado)", "categoryId": categoryByName(t, ana, "expense", "Mercado"), "date": "2026-10-02",
	}, 201, &typed)

	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	item := findByDescription(t, pending(t, ana), "MERCADO")
	if item.SuggestedMatch == nil || item.SuggestedMatch.ID != typed.ID || item.SuggestedMatch.Description != "Mercado (digitado)" || item.SuggestedMatch.Date != "2026-10-02" {
		t.Fatalf("suggested match: %+v", item.SuggestedMatch)
	}
	if findByDescription(t, pending(t, ana), "UBER").SuggestedMatch != nil {
		t.Fatal("a line with nothing similar must have no suggested match")
	}
}

func TestOneTransactionIsSuggestedToOnlyOneLine(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	var typed ledger.Transaction
	ana.Do("POST", ana.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": 1000, "description": "Almoço", "categoryId": apitest.FirstCategory(t, ana, "expense"), "date": "2026-10-01",
	}, 201, &typed)
	// two identical lines: only one of them can be that lunch
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, apitest.OfxRows("20261001|-10.00|A|ALMOCO", "20261001|-10.00|B|ALMOCO"), 200)
	n := 0
	for _, it := range pending(t, ana) {
		if it.SuggestedMatch != nil {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("%d lines got the same suggested transaction, want exactly 1", n)
	}
}

func TestAlreadyLinkedTransactionsAreNotSuggestedAgain(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	var typed ledger.Transaction
	ana.Do("POST", ana.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": 1000, "description": "Almoço", "categoryId": apitest.FirstCategory(t, ana, "expense"), "date": "2026-10-01",
	}, 201, &typed)
	apitest.ImportFile(t, ana, acc.ID, apitest.OfxRows("20261001|-10.00|A|ALMOCO"), 200)
	ana.Do("POST", ana.WPath("/inbox/%d/match", pending(t, ana)[0].ID), map[string]any{"transactionId": typed.ID}, 204, nil)

	apitest.ImportFile(t, ana, acc.ID, apitest.OfxRows("20261001|-10.00|B|ALMOCO OUTRO DIA"), 200)
	if m := pending(t, ana)[0].SuggestedMatch; m != nil {
		t.Fatalf("a transaction that is already linked was suggested again: %+v", m)
	}
}

func TestInboxOnlyListsPendingByDefaultAndCanFilter(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	ana.Do("POST", ana.WPath("/inbox/%d/ignore", findByDescription(t, pending(t, ana), "UBER").ID), nil, 204, nil)

	var ignored []inboxItem
	ana.Do("GET", ana.WPath("/inbox?status=ignored"), nil, 200, &ignored)
	if len(ignored) != 1 || ignored[0].Status != "ignored" {
		t.Fatalf("ignored: %+v", ignored)
	}
	ana.Do("GET", ana.WPath("/inbox?status=nonsense"), nil, 400, nil)
}

func TestInboxChangesNotifyOtherMembers(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	bia := app.Register("Bia", "bia@example.com")
	apitest.ShareWallet(ana, bia, "editor")
	stream := apitest.OpenStream(t, bia)

	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	deadline := time.After(2 * time.Second)
	for {
		select {
		case l := <-stream:
			if l == `data: {"type":"changed"}` {
				return
			}
		case <-deadline:
			t.Fatal("event did not arrive")
		}
	}
}

// ---- review in bulk ----

// idsOf lists the ids of the lines, the way the page sends the lines it counted.
func idsOf(list []inboxItem) []int64 {
	ids := make([]int64, len(list))
	for i, it := range list {
		ids[i] = it.ID
	}
	return ids
}

func TestBulkCallsTouchOnlyTheLinesTheyWereGiven(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	typeIn(t, ana, 4890, "2026-10-01")
	apitest.ImportFile(t, ana, acc.ID, monthStatement, 200)
	seen := idsOf(pending(t, ana))
	// another statement comes in after the page counted the lines
	typeIn(t, ana, 1000, "2026-10-09")
	apitest.ImportFile(t, ana, acc.ID, apitest.OfxRows("20261009|-10.00|L1|ALMOCO", "20261009|-7.00|L2|PADARIA"), 200)

	var linked struct{ Matched int }
	ana.Do("POST", ana.WPath("/inbox/match-suggested"), map[string]any{"ids": seen}, 200, &linked)
	var ignored struct{ Ignored []int64 }
	ana.Do("POST", ana.WPath("/inbox/ignore-unsuggested"), map[string]any{"ids": seen}, 200, &ignored)
	if linked.Matched != 1 || len(ignored.Ignored) != 2 {
		t.Fatalf("matched %d, ignored %v: want 1 and the 2 unsuggested lines that were seen", linked.Matched, ignored.Ignored)
	}
	if left := pending(t, ana); len(left) != 2 || !findAny(left, "ALMOCO") || !findAny(left, "PADARIA") {
		t.Fatalf("lines imported later must stay pending: %+v", left)
	}
}

// typeIn creates a transaction by hand, the way a person types one in before importing the statement.
func typeIn(t *testing.T, c *apitest.Client, cents int64, date string) ledger.Transaction {
	t.Helper()
	var tx ledger.Transaction
	c.Do("POST", c.WPath("/transactions"), map[string]any{
		"kind": "expense", "amountCents": cents, "description": "digitado", "categoryId": apitest.FirstCategory(t, c, "expense"), "date": date,
	}, 201, &tx)
	return tx
}

func TestMatchSuggestedLinksEveryLookAlike(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	typeIn(t, ana, 4890, "2026-10-01")
	typeIn(t, ana, 2500, "2026-10-06")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)

	var got struct{ Matched int }
	ana.Do("POST", ana.WPath("/inbox/match-suggested"), map[string]any{"ids": idsOf(pending(t, ana))}, 200, &got)
	if got.Matched != 2 {
		t.Fatalf("matched %d, want 2", got.Matched)
	}
	left := pending(t, ana)
	if len(left) != 1 || !strings.Contains(left[0].Description, "SALARIO") {
		t.Fatalf("pending after matching: %+v", left)
	}
	var list []ledger.Transaction
	ana.Do("GET", ana.WPath("/transactions?from=2026-10-01&to=2026-10-31"), nil, 200, &list)
	if len(list) != 2 {
		t.Fatalf("linking must not create transactions: %+v", list)
	}
}

func TestMatchSuggestedSkipsATransactionAlreadyLinked(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	acc := newAccount(t, ana, "Conta")
	typed := typeIn(t, ana, 1000, "2026-10-01")
	apitest.ImportFile(t, ana, acc.ID, apitest.OfxRows("20261001|-10.00|A|ALMOCO"), 200)
	suggested := pending(t, ana)[0]
	// another line takes that transaction first, by hand
	apitest.ImportFile(t, ana, acc.ID, apitest.OfxRows("20261002|-10.00|B|OUTRO ALMOCO"), 200)
	other := findByDescription(t, pending(t, ana), "OUTRO")
	ana.Do("POST", ana.WPath("/inbox/%d/match", other.ID), map[string]any{"transactionId": typed.ID}, 204, nil)

	var got struct{ Matched int }
	ana.Do("POST", ana.WPath("/inbox/match-suggested"), map[string]any{"ids": idsOf(pending(t, ana))}, 200, &got)
	if got.Matched != 0 {
		t.Fatalf("matched %d, want 0", got.Matched)
	}
	if left := pending(t, ana); len(left) != 1 || left[0].ID != suggested.ID {
		t.Fatalf("the line whose transaction is taken must stay pending: %+v", left)
	}
}

func TestIgnoreUnsuggestedLeavesSuggestedLines(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	typeIn(t, ana, 4890, "2026-10-01")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	uber := findByDescription(t, pending(t, ana), "UBER")
	salary := findByDescription(t, pending(t, ana), "SALARIO")

	var got struct{ Ignored []int64 }
	ana.Do("POST", ana.WPath("/inbox/ignore-unsuggested"), map[string]any{"ids": idsOf(pending(t, ana))}, 200, &got)
	if !slices.Equal(got.Ignored, []int64{uber.ID, salary.ID}) && !slices.Equal(got.Ignored, []int64{salary.ID, uber.ID}) {
		t.Fatalf("ignored %v, want the uber and salary lines", got.Ignored)
	}
	if left := pending(t, ana); len(left) != 1 || left[0].SuggestedMatch == nil {
		t.Fatalf("the line with a look-alike must stay: %+v", left)
	}
}

func TestRestoreBringsIgnoredLinesBack(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	apitest.ImportFile(t, ana, newAccount(t, ana, "Conta").ID, monthStatement, 200)
	mercado := findByDescription(t, pending(t, ana), "MERCADO")
	uber := findByDescription(t, pending(t, ana), "UBER")
	salary := findByDescription(t, pending(t, ana), "SALARIO")
	ana.Do("POST", ana.WPath("/inbox/%d/ignore", uber.ID), nil, 204, nil)
	ana.Do("POST", ana.WPath("/inbox/%d/accept", mercado.ID), map[string]any{"categoryId": categoryByName(t, ana, "expense", "Mercado")}, 201, nil)

	// another wallet's ignored line is not touched
	bia := app.Register("Bia", "bia@example.com")
	apitest.ImportFile(t, bia, newAccount(t, bia, "Conta").ID, monthStatement, 200)
	biaLine := pending(t, bia)[0]
	bia.Do("POST", bia.WPath("/inbox/%d/ignore", biaLine.ID), nil, 204, nil)

	var got struct{ Restored int }
	ana.Do("POST", ana.WPath("/inbox/restore"), map[string]any{"ids": []int64{uber.ID, mercado.ID, salary.ID, biaLine.ID}}, 200, &got)
	if got.Restored != 1 {
		t.Fatalf("restored %d, want only the ignored line of this wallet", got.Restored)
	}
	if len(pending(t, ana)) != 2 || findAny(pending(t, ana), "MERCADO") {
		t.Fatalf("pending after restore: %+v", pending(t, ana))
	}
	if len(pending(t, bia)) != 2 {
		t.Fatal("another wallet's line came back")
	}

	ids := make([]int64, 5001)
	ana.Do("POST", ana.WPath("/inbox/restore"), map[string]any{"ids": ids}, 400, nil)
}

func TestBulkCallsNeverTouchAnotherWallet(t *testing.T) {
	app := apitest.New(t)
	ana := app.Register("Ana", "ana@example.com")
	bia := app.Register("Bia", "bia@example.com")
	typeIn(t, bia, 4890, "2026-10-01")
	apitest.ImportFile(t, bia, newAccount(t, bia, "Conta").ID, monthStatement, 200)
	biaIDs := idsOf(pending(t, bia))

	// Ana sends Bia's line ids to her own wallet's bulk routes
	var linked struct{ Matched int }
	ana.Do("POST", ana.WPath("/inbox/match-suggested"), map[string]any{"ids": biaIDs}, 200, &linked)
	var ignored struct{ Ignored []int64 }
	ana.Do("POST", ana.WPath("/inbox/ignore-unsuggested"), map[string]any{"ids": biaIDs}, 200, &ignored)
	if linked.Matched != 0 || len(ignored.Ignored) != 0 || len(pending(t, bia)) != 3 {
		t.Fatalf("matched %d, ignored %v, Bia has %d pending: another wallet's lines were touched", linked.Matched, ignored.Ignored, len(pending(t, bia)))
	}
}
