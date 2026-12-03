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

	apitest.Purchase(c, "income", "2026-09-10", pix) // before the picked start: carried only from the first month
	apitest.Purchase(c, "income", "2026-10-03", pix)
	apitest.Purchase(c, "expense", "2026-11-04", pix)
	apitest.Purchase(c, "expense", "2026-11-05", pix)
	apitest.Purchase(c, "expense", "2026-11-22", card.ID) // December's invoice, due 2026-12-27
	carried := func(month string) *int64 { t.Helper(); return getSummary(c, month).CarriedCents }

	c.Do("PATCH", c.WPath(""), map[string]any{"carryBalance": false}, 200, nil)
	if got := carried("2026-11"); got != nil {
		t.Fatalf("off: %d", *got)
	}
	c.Do("PATCH", c.WPath(""), map[string]any{"carryFrom": "2026-10"}, 200, nil)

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

	// from the first month with data, which moves back when older data arrives
	c.Do("PATCH", c.WPath(""), map[string]any{"carryFrom": "first"}, 200, nil)
	if got := carried("2026-11"); got == nil || *got != 17400 {
		t.Errorf("first, 2026-11: %v", deref(got))
	}
	if got := carried("2026-08"); got != nil {
		t.Errorf("first, before any data: %v", deref(got))
	}
	apitest.Purchase(c, "income", "2026-08-01", pix)
	if got := carried("2026-11"); got == nil || *got != 26100 {
		t.Errorf("first after an older income: %v", deref(got))
	}
	var list []struct{ FirstMonth *string }
	c.Do("GET", "/api/wallets", nil, 200, &list)
	if list[0].FirstMonth == nil || *list[0].FirstMonth != "2026-08" {
		t.Errorf("firstMonth: %+v", list[0])
	}
}

// A wallet with no data and the default start carries nothing, rather than nothing to show.
func TestCarriedWithoutData(t *testing.T) {
	c, _ := cardApp(t)
	if got := getSummary(c, "2026-12").CarriedCents; got == nil || *got != 0 {
		t.Fatalf("got %v, want 0", deref(got))
	}
}

func ptr(n int64) *int64 { return &n }

func deref(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}
