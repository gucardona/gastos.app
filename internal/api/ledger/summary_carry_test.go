package ledger_test

import (
	"testing"
	"time"

	"gastos/internal/api/apitest"
)

// The carry is the realized balance of the months from the start up to the one before the shown month.
func TestCarriedBalance(t *testing.T) {
	c, card := cardApp(t) // today 2026-12-05
	app, loc := c.App(), c.App().Server().Cfg.Location
	at := func(y int, m time.Month, d int) {
		app.SetNow(func() time.Time { return time.Date(y, m, d, 12, 0, 0, 0, loc) })
	}
	var methods []apitest.PaymentMethod
	c.Do("GET", c.WPath("/payment-methods"), nil, 200, &methods)
	pix := methods[0].ID

	apitest.Purchase(c, "income", "2026-09-10", pix) // before the start: never carried
	apitest.Purchase(c, "income", "2026-10-03", pix)
	apitest.Purchase(c, "expense", "2026-11-04", pix)
	apitest.Purchase(c, "expense", "2026-11-05", pix)
	apitest.Purchase(c, "expense", "2026-11-22", card.ID) // December's invoice, due 2026-12-27
	carried := func(month string) *int64 { t.Helper(); return getSummary(c, month).CarriedCents }

	c.Do("PATCH", c.WPath(""), map[string]any{"carryBalance": false}, 200, nil)
	if got := carried("2026-11"); got != nil {
		t.Fatalf("off: %d", *got)
	}
	at(2026, 10, 10)
	c.Do("PATCH", c.WPath(""), map[string]any{"carryBalance": true}, 200, nil)
	at(2026, 12, 5)

	tests := []struct {
		month string
		want  *int64
	}{
		{"2026-09", nil},
		{"2026-10", ptr(0)},
		{"2026-11", ptr(8700)},
		{"2026-12", ptr(-8700)},
		{"2027-01", ptr(-8700)}, // the card invoice is not due yet
	}
	for _, tt := range tests {
		got := carried(tt.month)
		if (got == nil) != (tt.want == nil) || (got != nil && *got != *tt.want) {
			t.Errorf("%s: got %v, want %v", tt.month, deref(got), deref(tt.want))
		}
	}
	at(2026, 12, 27)
	if got := carried("2027-01"); got == nil || *got != -17400 {
		t.Errorf("after the invoice is due: %v", deref(got))
	}
}

func ptr(n int64) *int64 { return &n }

func deref(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}
