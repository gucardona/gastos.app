package ledger

import (
	"context"
	"database/sql"
	"net/http"
	"sort"
	"time"

	"gastos/internal/api/httpx"
	"gastos/internal/billing"
	"gastos/internal/money"
	"gastos/internal/recurrence"
)

// categoryTotal is what a category received or spent in the month.
type categoryTotal struct {
	CategoryID  int64  `json:"categoryId"`
	Kind        string `json:"kind"`
	Cents       int64  `json:"cents"`
	BudgetCents *int64 `json:"budgetCents"`
}

// MonthTotals is a month's income and expense.
type MonthTotals struct {
	IncomeCents  int64 `json:"incomeCents"`
	ExpenseCents int64 `json:"expenseCents"`
}

// memberBalance is how much a member is owed (positive) or owes (negative) in the wallet.
type memberBalance struct {
	UserID   int64 `json:"userId"`
	NetCents int64 `json:"netCents"`
}

// summaryDTO is the monthly summary as the API returns it.
type summaryDTO struct {
	Month             string           `json:"month"`
	IncomeCents       int64            `json:"incomeCents"`
	ExpenseCents      int64            `json:"expenseCents"`
	BalanceCents      int64            `json:"balanceCents"`
	DailyAverageCents int64            `json:"dailyAverageCents"`
	ByCategory        []categoryTotal  `json:"byCategory"`
	ByEssentiality    map[string]int64 `json:"byEssentiality"`
	Previous          MonthTotals      `json:"previous"`
	// CarriedCents is the balance carried from the months before, or nil when the wallet does not carry or month is before the start.
	CarriedCents *int64 `json:"carriedCents"`
	// Only present when splitting is enabled on the wallet.
	MemberBalances       any `json:"memberBalances,omitempty"`
	SuggestedSettlements any `json:"suggestedSettlements,omitempty"`
	// What is still to come this month (recurring projections and transactions dated after today); the totals above are realized only.
	UpcomingIncomeCents  int64      `json:"upcomingIncomeCents"`
	UpcomingExpenseCents int64      `json:"upcomingExpenseCents"`
	Upcoming             []upcoming `json:"upcoming"`
}

// upcoming is either a projected recurring occurrence (RecurrenceID) or a transaction dated after today (TransactionID).
type upcoming struct {
	RecurrenceID    int64  `json:"recurrenceId"`
	TransactionID   *int64 `json:"transactionId,omitempty"`
	Date            string `json:"date"`
	Kind            string `json:"kind"`
	AmountCents     int64  `json:"amountCents"`
	Description     string `json:"description"`
	CategoryID      *int64 `json:"categoryId"`
	PaymentMethodID *int64 `json:"paymentMethodId"`
}

// monthRange returns the first and last day of month (YYYY-MM), or false when it does not parse.
func monthRange(month string) (first, last string, ok bool) {
	t, err := time.Parse("2006-01", month)
	if err != nil {
		return "", "", false
	}
	return t.Format(httpx.DateLayout), t.AddDate(0, 1, -1).Format(httpx.DateLayout), true
}

// totals sums what the month (a card purchase counts in its invoice's month) realized up to today: a card purchase is
// realized when its invoice is due, as a later-dated Pix is on its date.
func (s *Handler) totals(ctx context.Context, walletID int64, month, today string) (MonthTotals, error) {
	var m MonthTotals
	rows, err := s.DB.QueryContext(ctx,
		`SELECT kind, SUM(amount_cents) FROM transactions WHERE wallet_id = ? AND month = ? AND COALESCE(invoice_due, date) <= ? GROUP BY kind`,
		walletID, month, today)
	if err != nil {
		return m, err
	}
	defer rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for rows.Next() {
		var kind string
		var sum int64
		if err := rows.Scan(&kind, &sum); err != nil {
			return m, err
		}
		if kind == "income" {
			m.IncomeCents = sum
		} else {
			m.ExpenseCents = sum
		}
	}
	return m, rows.Err()
}

// carried returns the realized balance of the wallet's months from its carry start up to the one before month, or
// nil when the wallet does not carry or month is before the start. A card purchase counts in its invoice's month.
func (s *Handler) carried(ctx context.Context, walletID int64, month, today string) (*int64, error) {
	var from sql.NullString
	var sum int64
	// 'first' is the first month with a transaction, or the shown month when there is none, which carries 0
	err := s.DB.QueryRowContext(ctx, `
		WITH w AS (
			SELECT id, CASE carry_from WHEN 'first' THEN COALESCE((SELECT MIN(month) FROM transactions WHERE wallet_id = wallets.id), ?)
				ELSE carry_from END AS start
			FROM wallets WHERE id = ?)
		SELECT w.start, COALESCE((SELECT SUM(CASE t.kind WHEN 'income' THEN t.amount_cents ELSE -t.amount_cents END)
			FROM transactions t WHERE t.wallet_id = w.id AND t.month >= w.start AND t.month < ? AND COALESCE(t.invoice_due, t.date) <= ?), 0)
		FROM w`, month, walletID, month, today).Scan(&from, &sum)
	if err != nil || !from.Valid || month < from.String {
		return nil, err
	}
	return &sum, nil
}

// summary handles GET /summary?month=YYYY-MM.
func (s *Handler) summary(w http.ResponseWriter, r *http.Request) error {
	ctx, walletID := r.Context(), httpx.WalletIDFrom(r.Context())
	month := r.URL.Query().Get("month")
	first, last, ok := monthRange(month)
	if !ok {
		return httpx.ValidationError(map[string]string{"month": "obrigatório (YYYY-MM)"})
	}
	prevMonth := mustDate(first).AddDate(0, -1, 0).Format("2006-01")
	now := s.Now().In(s.Cfg.Location)
	// realized money is what is dated up to today; later dates are still to come (see upcoming)
	today := now.Format(httpx.DateLayout)

	cur, err := s.totals(ctx, walletID, month, today)
	if err != nil {
		return err
	}
	prev, err := s.totals(ctx, walletID, prevMonth, today)
	if err != nil {
		return err
	}

	out := summaryDTO{
		Month: month, IncomeCents: cur.IncomeCents, ExpenseCents: cur.ExpenseCents,
		BalanceCents: cur.IncomeCents - cur.ExpenseCents, Previous: prev,
		ByEssentiality: map[string]int64{"essential": 0, "nonessential": 0, "investment": 0},
		ByCategory:     []categoryTotal{},
	}

	if out.CarriedCents, err = s.carried(ctx, walletID, month, today); err != nil {
		return err
	}
	nowMonth := now.Format("2006-01")
	days := int64(0)
	switch {
	case month == nowMonth:
		days = int64(now.Day())
	case month < nowMonth:
		days = int64(mustDate(last).Day())
	}
	if days > 0 {
		out.DailyAverageCents = cur.ExpenseCents / days
	}
	if out.Upcoming, err = s.upcoming(ctx, walletID, first, last, today); err != nil {
		return err
	}
	for _, u := range out.Upcoming {
		if u.Kind == "income" {
			out.UpcomingIncomeCents += u.AmountCents
		} else {
			out.UpcomingExpenseCents += u.AmountCents
		}
	}

	rows, err := s.DB.QueryContext(ctx, `
		SELECT c.id, c.kind, COALESCE(SUM(t.amount_cents), 0) AS cents, b.limit_cents
		FROM categories c
		LEFT JOIN transactions t ON t.category_id = c.id AND t.month = ? AND COALESCE(t.invoice_due, t.date) <= ?
		LEFT JOIN budgets b ON b.category_id = c.id
		WHERE c.wallet_id = ?
		GROUP BY c.id, b.limit_cents
		HAVING cents > 0 OR b.limit_cents IS NOT NULL
		ORDER BY cents DESC, c.id`, month, today, walletID)
	if err != nil {
		return err
	}
	defer rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for rows.Next() {
		var c categoryTotal
		if err := rows.Scan(&c.CategoryID, &c.Kind, &c.Cents, &c.BudgetCents); err != nil {
			return err
		}
		out.ByCategory = append(out.ByCategory, c)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md

	ess, err := s.DB.QueryContext(ctx, `
		SELECT c.essentiality, SUM(t.amount_cents)
		FROM transactions t JOIN categories c ON c.id = t.category_id
		WHERE t.wallet_id = ? AND t.kind = 'expense' AND t.month = ? AND COALESCE(t.invoice_due, t.date) <= ?
		GROUP BY c.essentiality`, walletID, month, today)
	if err != nil {
		return err
	}
	defer ess.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for ess.Next() {
		var key string
		var sum int64
		if err := ess.Scan(&key, &sum); err != nil {
			return err
		}
		out.ByEssentiality[key] = sum
	}
	if err := ess.Err(); err != nil {
		return err
	}
	ess.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md

	var splitting bool
	if err := s.DB.QueryRowContext(ctx, `SELECT splitting_enabled FROM wallets WHERE id = ?`, walletID).Scan(&splitting); err != nil {
		return err
	}
	if splitting {
		net, order, err := s.memberNet(ctx, walletID, today)
		if err != nil {
			return err
		}
		balances := make([]memberBalance, 0, len(order))
		for _, id := range order {
			balances = append(balances, memberBalance{id, net[id]})
		}
		out.MemberBalances = balances
		out.SuggestedSettlements = suggestSettlements(net)
	}
	httpx.WriteJSON(w, http.StatusOK, out)
	return nil
}

// upcoming lists what the month still holds after today: the occurrences of enabled expense/income recurrences
// (today's are materialized already), leaving out those already present as a transaction or deleted by a person,
// and the transactions dated after today.
func (s *Handler) upcoming(ctx context.Context, walletID int64, first, last, today string) ([]upcoming, error) {
	out := []upcoming{}
	if last <= today {
		return out, nil
	}
	month := first[:7]
	rows, err := s.DB.QueryContext(ctx, `
		SELECT r.id, r.kind, r.amount_cents, COALESCE(NULLIF(r.description, ''), c.name, ''), r.category_id, r.payment_method_id,
		       r.day_of_month, r.start_date, COALESCE(r.end_date, ''), pm.closing_day, pm.due_day
		FROM recurrences r LEFT JOIN categories c ON c.id = r.category_id LEFT JOIN payment_methods pm ON pm.id = r.payment_method_id
		WHERE r.wallet_id = ? AND r.enabled = 1 AND r.kind IN ('expense', 'income')`, walletID)
	if err != nil {
		return nil, err
	}
	defer rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	type candidate struct {
		u     upcoming
		occur string // the occurrence's own month, the key it is materialized or skipped under
	}
	var candidates []candidate
	for rows.Next() {
		var u upcoming
		var day int
		var start, end string
		var closing, dueDay sql.NullInt64
		if err := rows.Scan(&u.RecurrenceID, &u.Kind, &u.AmountCents, &u.Description, &u.CategoryID, &u.PaymentMethodID,
			&day, &start, &end, &closing, &dueDay); err != nil {
			return nil, err
		}
		occ, err := recurrence.Occurrences(day, start, end, last)
		if err != nil {
			continue // an invalid recurrence is logged by the materializer
		}
		// on a card, an occurrence counts in its invoice's month, up to two months after its own, and is paid on the due day
		for _, o := range occ[max(0, len(occ)-3):] {
			paid := o.Date
			if closing.Valid && dueDay.Valid {
				d, err := billing.InvoiceDue(o.Date, int(closing.Int64), int(dueDay.Int64))
				if err != nil {
					continue
				}
				paid = d
			}
			// an occurrence up to today is a transaction already (materialized), listed below if its invoice is still due
			if paid[:7] == month && o.Date > today {
				u.Date = paid
				candidates = append(candidates, candidate{u, o.Month})
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for _, c := range candidates {
		var gone bool // already a transaction, or deleted by a person
		if err := s.DB.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM transactions WHERE recurrence_id = ? AND occurrence = ?)
			    OR EXISTS (SELECT 1 FROM recurrence_skips WHERE recurrence_id = ? AND occurrence = ?)`,
			c.u.RecurrenceID, c.occur, c.u.RecurrenceID, c.occur).Scan(&gone); err != nil {
			return nil, err
		}
		if !gone {
			out = append(out, c.u)
		}
	}

	// transactions typed with a later date are still to come too (an occurrence is materialized only up to today)
	trows, err := s.DB.QueryContext(ctx, `
		SELECT t.id, t.kind, t.amount_cents, COALESCE(NULLIF(t.description, ''), c.name, ''), t.category_id, t.payment_method_id, COALESCE(t.invoice_due, t.date)
		FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
		WHERE t.wallet_id = ? AND t.month = ? AND COALESCE(t.invoice_due, t.date) > ?`, walletID, month, today)
	if err != nil {
		return nil, err
	}
	defer trows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for trows.Next() {
		var u upcoming
		var id int64
		if err := trows.Scan(&id, &u.Kind, &u.AmountCents, &u.Description, &u.CategoryID, &u.PaymentMethodID, &u.Date); err != nil {
			return nil, err
		}
		u.TransactionID = &id
		out = append(out, u)
	}
	if err := trows.Err(); err != nil {
		return nil, err
	}
	// by date, then the transactions (recurrenceId 0) by id, then the projections by recurrence
	key := func(u upcoming) int64 {
		if u.TransactionID != nil {
			return *u.TransactionID
		}
		return 0
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Date != out[j].Date {
			return out[i].Date < out[j].Date
		}
		if out[i].RecurrenceID != out[j].RecurrenceID {
			return out[i].RecurrenceID < out[j].RecurrenceID
		}
		return key(out[i]) < key(out[j])
	})
	return out, nil
}

// memberNet computes each member's balance over the wallet's history up to today (later dates have not happened yet):
// whoever paid a split expense is credited the total; each participant is debited their share
// (allocated in cents, the same as the transaction list shows); settlements move balance from the sender to the receiver.
func (s *Handler) memberNet(ctx context.Context, walletID int64, today string) (map[int64]int64, []int64, error) {
	net := map[int64]int64{}
	var order []int64

	mrows, err := s.DB.QueryContext(ctx, `SELECT user_id FROM wallet_members WHERE wallet_id = ? ORDER BY user_id`, walletID)
	if err != nil {
		return nil, nil, err
	}
	defer mrows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for mrows.Next() {
		var id int64
		if err := mrows.Scan(&id); err != nil {
			return nil, nil, err
		}
		net[id] = 0
		order = append(order, id)
	}
	if err := mrows.Err(); err != nil {
		return nil, nil, err
	}
	mrows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md

	rows, err := s.DB.QueryContext(ctx, `
		SELECT t.id, t.amount_cents, t.paid_by_user_id, ts.user_id, ts.share_bp
		FROM transactions t JOIN transaction_splits ts ON ts.transaction_id = t.id
		WHERE t.wallet_id = ? AND t.kind = 'expense' AND t.date <= ? ORDER BY t.id, ts.user_id`, walletID, today)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md

	var curID, curAmount, curPayer int64
	var users, shares []int64
	flush := func() {
		if curID == 0 {
			return
		}
		net[curPayer] += curAmount
		for i, part := range money.Allocate(curAmount, shares) {
			net[users[i]] -= part
		}
		users, shares = users[:0], shares[:0]
	}
	for rows.Next() {
		var id, amount, payer, uid, bp int64
		if err := rows.Scan(&id, &amount, &payer, &uid, &bp); err != nil {
			return nil, nil, err
		}
		if id != curID {
			flush()
			curID, curAmount, curPayer = id, amount, payer
		}
		users, shares = append(users, uid), append(shares, bp)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	flush()
	rows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md

	srows, err := s.DB.QueryContext(ctx, `SELECT from_user_id, to_user_id, amount_cents FROM settlements WHERE wallet_id = ? AND date <= ?`, walletID, today)
	if err != nil {
		return nil, nil, err
	}
	defer srows.Close() //nolint:errcheck,gosec // moved unchanged, see docs/security.md
	for srows.Next() {
		var from, to, amount int64
		if err := srows.Scan(&from, &to, &amount); err != nil {
			return nil, nil, err
		}
		net[from] += amount
		net[to] -= amount
	}
	return net, order, srows.Err()
}
