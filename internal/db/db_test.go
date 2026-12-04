package db

import (
	"context"
	"database/sql"
	"fmt"
	"gastos/internal/testutil"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func openTemp(t *testing.T) *sql.DB {
	t.Helper()
	d, err := Open(filepath.Join(testutil.TempDir(t), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	return d
}

func mustExec(t *testing.T, d *sql.DB, q string) {
	t.Helper()
	if _, err := d.Exec(q); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func TestPragmasOnEveryConnection(t *testing.T) {
	d := openTemp(t)
	ctx := context.Background()
	var conns []*sql.Conn
	for i := 0; i < 3; i++ {
		c, err := d.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		conns = append(conns, c)
	}
	for i, c := range conns {
		var fk, timeout int
		if err := c.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&fk); err != nil {
			t.Fatal(err)
		}
		if err := c.QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&timeout); err != nil {
			t.Fatal(err)
		}
		if fk != 1 || timeout != 5000 {
			t.Errorf("conn %d: foreign_keys=%d busy_timeout=%d", i, fk, timeout)
		}
		c.Close()
	}
}

func TestDeleteWalletCascades(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	mustExec(t, d, `INSERT INTO wallets (id, name) VALUES (1, 'W')`)
	mustExec(t, d, `INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 1, 'owner')`)
	mustExec(t, d, `INSERT INTO categories (id, wallet_id, kind, name, icon, color, essentiality) VALUES (1, 1, 'expense', 'C', 'x', '#000000', 'essential')`)
	mustExec(t, d, `INSERT INTO transactions (wallet_id, kind, amount_cents, description, category_id, date, paid_by_user_id, created_by) VALUES (1, 'expense', 100, 'd', 1, '2026-10-01', 1, 1)`)
	mustExec(t, d, `DELETE FROM wallets WHERE id = 1`)
	for _, table := range []string{"wallet_members", "categories", "transactions"} {
		var n int
		d.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n)
		if n != 0 {
			t.Errorf("%s: %d rows after deleting the wallet", table, n)
		}
	}
}

func TestOneOwnerPerWallet(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1,'A','a@x','h'), (2,'B','b@x','h')`)
	mustExec(t, d, `INSERT INTO wallets (id, name) VALUES (1, 'W')`)
	mustExec(t, d, `INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 1, 'owner')`)
	if _, err := d.Exec(`INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 2, 'owner')`); err == nil {
		t.Fatal("a second owner should violate the unique index")
	}
}

func TestOpenFailsWhenParentIsAFile(t *testing.T) {
	file := filepath.Join(testutil.TempDir(t), "arquivo")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(filepath.Join(file, "sub", "g.db")); err == nil {
		t.Fatal("should fail when the parent directory is a file")
	}
}

func TestOpenFailsOnACorruptFile(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	if err := os.WriteFile(path, []byte("this is not a sqlite database, it is just text garbage with more than a hundred bytes to get past the header..........."), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(path); err == nil {
		t.Fatal("a corrupt file should fail on open")
	}
}

func TestOpenCreatesFullSchema(t *testing.T) {
	d := openTemp(t)
	for _, table := range []string{"bank_accounts", "bank_transactions", "categorization_rules", "ai_settings", "chat_messages", "ai_usage", "fx_rate"} {
		var n int
		d.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&n)
		if n != 1 {
			t.Errorf("table %s missing", table)
		}
	}
	var ddl string
	if err := d.QueryRow(`SELECT sql FROM sqlite_master WHERE name='transactions'`).Scan(&ddl); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(ddl, "source") || !strings.Contains(ddl, "'manual','recurring','bank'") {
		t.Errorf("transactions.source with its CHECK missing: %s", ddl)
	}
	var v, col int
	d.QueryRow(`PRAGMA user_version`).Scan(&v)
	if v != latestVersion() || v != 12 {
		t.Errorf("user_version = %d, want latest %d (12)", v, latestVersion())
	}
	d.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('wallet_members') WHERE name = 'default_share_bp'`).Scan(&col)
	if col != 1 {
		t.Error("wallet_members.default_share_bp missing")
	}
}

func TestOpenRefusesOldSchemaVersions(t *testing.T) {
	for _, old := range []int{1, 2, 3} {
		path := filepath.Join(testutil.TempDir(t), "t.db")
		raw, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		mustExec(t, raw, `CREATE TABLE marker (x INTEGER)`)
		mustExec(t, raw, fmt.Sprintf(`PRAGMA user_version = %d`, old))
		raw.Close()

		_, err = Open(path)
		if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("database is at schema version %d, this binary knows versions 4 to %d", old, latestVersion())) {
			t.Fatalf("v%d: want a schema version error, got %v", old, err)
		}
		raw, err = sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		var v, n int
		raw.QueryRow(`PRAGMA user_version`).Scan(&v)
		raw.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name <> 'marker'`).Scan(&n)
		raw.Close()
		if v != old || n != 0 {
			t.Errorf("v%d database was modified: version %d, extra objects %d", old, v, n)
		}
	}
}

func TestOpenIsIdempotent(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	d.Close()
	d, err = Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer d.Close()
	var n int
	d.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n)
	if n != 1 {
		t.Fatalf("users = %d after reopen, want 1", n)
	}
}

func TestOpenRefusesNewerSchemaVersion(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	newer := latestVersion() + 1
	mustExec(t, raw, fmt.Sprintf(`PRAGMA user_version = %d`, newer))
	raw.Close()
	if _, err := Open(path); err == nil || !strings.Contains(err.Error(), fmt.Sprintf("schema version %d", newer)) {
		t.Fatalf("want a schema version error, got %v", err)
	}
}

func TestLimitColumnsAndUsageTables(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	mustExec(t, d, `INSERT INTO ai_settings (user_id, api_key_enc, key_hint) VALUES (1, x'0102', '1234')`)
	for _, col := range []string{"daily_limit_cents", "monthly_limit_cents"} {
		mustExec(t, d, `UPDATE ai_settings SET `+col+` = 500 WHERE user_id = 1`)
		for _, bad := range []string{"0", "-1"} {
			if _, err := d.Exec(`UPDATE ai_settings SET ` + col + ` = ` + bad + ` WHERE user_id = 1`); err == nil {
				t.Errorf("%s = %s should violate the CHECK", col, bad)
			}
		}
	}
	mustExec(t, d, `INSERT INTO ai_usage (user_id, day, cost_micro_brl, input_tokens, output_tokens) VALUES (1, '2026-10-17', 1, 2, 3)`)
	mustExec(t, d, `INSERT INTO fx_rate (id, usd_brl_micro, fetched_at) VALUES (1, 5063100, '2026-10-17T00:00:00Z')`)
	if _, err := d.Exec(`INSERT INTO fx_rate (id, usd_brl_micro, fetched_at) VALUES (2, 1, 'x')`); err == nil {
		t.Error("fx_rate should hold a single row")
	}
	mustExec(t, d, `DELETE FROM users WHERE id = 1`)
	var usage int
	d.QueryRow(`SELECT COUNT(*) FROM ai_usage`).Scan(&usage)
	if usage != 0 {
		t.Error("ai_usage should cascade on user delete")
	}
}

func TestAISettingsConstraints(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	ins := func(retention int, model string) error {
		_, err := d.Exec(`INSERT OR REPLACE INTO ai_settings (user_id, api_key_enc, key_hint, model, retention_days) VALUES (1, x'00', '1234', ?, ?)`, model, retention)
		return err
	}
	for _, r := range []int{0, 31} {
		if ins(r, "claude-sonnet-5-5") == nil {
			t.Errorf("retention %d should be refused", r)
		}
	}
	if ins(7, "gpt-4") == nil {
		t.Error("unknown model should be refused")
	}
	for _, r := range []int{1, 30} {
		if err := ins(r, "claude-opus-5-5"); err != nil {
			t.Errorf("retention %d: %v", r, err)
		}
	}
}

// seedV4 builds a database exactly as the v4 binary left it (schema.sql, user_version 4) with real-looking rows.
func seedV4(t *testing.T, path string) {
	t.Helper()
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	mustExec(t, raw, _schemaSQL)
	mustExec(t, raw, `PRAGMA user_version = 4`)
	mustExec(t, raw, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h'), (2, 'B', 'b@x', 'h')`)
	mustExec(t, raw, `INSERT INTO wallets (id, name, splitting_enabled) VALUES (1, 'W', 1)`)
	mustExec(t, raw, `INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 1, 'owner'), (1, 2, 'editor')`)
	mustExec(t, raw, `INSERT INTO ai_settings (user_id, api_key_enc, key_hint, model, enabled, retention_days, daily_limit_cents) VALUES (1, x'0102', '1234', 'claude-opus-5-5', 1, 9, 500)`)
	mustExec(t, raw, `INSERT INTO chat_messages (user_id, wallet_id, role, content) VALUES (1, 1, 'user', 'oi')`)
	mustExec(t, raw, `INSERT INTO categories (id, wallet_id, kind, name, icon, color, essentiality) VALUES (1, 1, 'expense', 'C', 'x', '#000000', 'essential')`)
	mustExec(t, raw, `INSERT INTO transactions (id, wallet_id, kind, amount_cents, description, category_id, date, paid_by_user_id, created_by) VALUES (1, 1, 'expense', 1000, 'd', 1, '2026-10-01', 1, 1)`)
	mustExec(t, raw, `INSERT INTO transaction_splits (transaction_id, user_id, share_bp) VALUES (1, 1, 7000), (1, 2, 3000)`)
}

// TestOpenUpgradesVersion4InPlace mirrors production: a v4 database holding real rows is migrated, never recreated.
func TestOpenUpgradesVersion4InPlace(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	seedV4(t, path)
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	var v int
	d.QueryRow(`PRAGMA user_version`).Scan(&v)
	if v != 12 {
		t.Fatalf("user_version = %d, want 12", v)
	}
	for q, want := range map[string]int{
		`SELECT COUNT(*) FROM users`:                                                               2,
		`SELECT COUNT(*) FROM wallets`:                                                             1,
		`SELECT COUNT(*) FROM wallet_members WHERE default_share_bp IS NULL`:                       2,
		`SELECT COUNT(*) FROM wallet_members WHERE default_payment_method_id IS NULL`:              2,
		`SELECT COUNT(*) FROM wallets WHERE carry_from = 'first'`:                                  1,
		`SELECT COUNT(*) FROM ai_settings WHERE daily_limit_cents = 500 AND api_key_enc = x'0102'`: 1,
		`SELECT COUNT(*) FROM chat_messages WHERE content = 'oi'`:                                  1,
		`SELECT COUNT(*) FROM sqlite_master WHERE name IN ('recurrence_skips', 'transactions_remember_deleted_occurrence', 'settlements_remember_deleted_occurrence')`: 3,
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'invite_codes'`:                                                                            1,
		`SELECT COUNT(*) FROM transactions WHERE month = '2026-10' AND invoice_due IS NULL`:                                                                            1,
		`SELECT COUNT(*) FROM transactions WHERE amount_cents = 1000`:                                                                                                  1,
		`SELECT SUM(share_bp) FROM transaction_splits WHERE transaction_id = 1`:                                                                                        10000,
	} {
		var n int
		if err := d.QueryRow(q).Scan(&n); err != nil || n != want {
			t.Errorf("%s = %d (%v), want %d", q, n, err, want)
		}
	}
}

func TestDefaultShareCheck(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	mustExec(t, d, `INSERT INTO wallets (id, name) VALUES (1, 'W')`)
	mustExec(t, d, `INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 1, 'owner')`)
	for _, ok := range []string{"1", "10000", "NULL"} {
		mustExec(t, d, `UPDATE wallet_members SET default_share_bp = `+ok)
	}
	for _, bad := range []string{"0", "10001"} {
		if _, err := d.Exec(`UPDATE wallet_members SET default_share_bp = ` + bad); err == nil {
			t.Errorf("default_share_bp = %s should violate the CHECK", bad)
		}
	}
}

func TestFailedMigrationKeepsVersion(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, raw, _schemaSQL)
	mustExec(t, raw, `ALTER TABLE wallet_members ADD COLUMN default_share_bp TEXT`) // collides with migration 0005
	mustExec(t, raw, `PRAGMA user_version = 4`)
	raw.Close()
	if _, err := Open(path); err == nil {
		t.Fatal("the colliding migration should fail")
	}
	raw, err = sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	var v int
	var typ string
	raw.QueryRow(`PRAGMA user_version`).Scan(&v)
	raw.QueryRow(`SELECT type FROM pragma_table_info('wallet_members') WHERE name = 'default_share_bp'`).Scan(&typ)
	if v != 4 || typ != "TEXT" {
		t.Fatalf("partial migration: version %d, column type %q", v, typ)
	}
}

func TestUpgradeMakesPreMigrationCopy(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	seedV4(t, path)
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	cp, err := sql.Open("sqlite", path+".pre-v4.bak")
	if err != nil {
		t.Fatal(err)
	}
	defer cp.Close()
	var v, users, cols int
	cp.QueryRow(`PRAGMA user_version`).Scan(&v)
	cp.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users)
	cp.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('wallet_members') WHERE name = 'default_share_bp'`).Scan(&cols)
	if v != 4 || users != 2 || cols != 0 {
		t.Fatalf("copy: version %d, users %d, new column %d; want 4, 2, 0", v, users, cols)
	}
}

func TestFreshDatabaseMakesNoCopy(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	if m, _ := filepath.Glob(path + ".pre-v*.bak"); len(m) != 0 {
		t.Fatalf("unexpected copies %v", m)
	}
}

func TestStalePreMigrationCopyIsMovedAsideAndRefreshed(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	seedV4(t, path)
	if err := os.WriteFile(path+".pre-v4.bak", []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path+".pre-v4.bak.tmp", []byte("partial"), 0o600); err != nil { // a leftover of a killed copy
		t.Fatal(err)
	}
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	kept, _ := filepath.Glob(path + ".pre-v4.bak.2*")
	if len(kept) != 1 {
		t.Fatalf("old copy should be kept under a timestamped name, got %v", kept)
	}
	if b, _ := os.ReadFile(kept[0]); string(b) != "old" {
		t.Fatal("moved copy lost its content")
	}
	if _, err := os.Stat(path + ".pre-v4.bak.tmp"); err == nil {
		t.Fatal("temporary copy left behind")
	}
	cp, err := sql.Open("sqlite", path+".pre-v4.bak")
	if err != nil {
		t.Fatal(err)
	}
	defer cp.Close()
	var v int
	if err := cp.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != 4 {
		t.Fatalf("fresh copy: version %d, err %v", v, err)
	}
}

// The documented rollback: drop the column and set the version back to 4; the next Open migrates again.
func TestRollbackByDroppingTheColumnThenMigratesAgain(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	seedV4(t, path)
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	// undo 0012, 0011, 0010, 0009, 0008, 0007, 0006 and then 0005, newest first, as docs/assistant.md says
	mustExec(t, raw, `UPDATE wallets SET carry_from = '2026-12' WHERE carry_from = 'first'; PRAGMA user_version=11;`)
	mustExec(t, raw, `PRAGMA user_version=10;`)
	mustExec(t, raw, `ALTER TABLE wallets DROP COLUMN carry_from; PRAGMA user_version=9;`)
	mustExec(t, raw, `ALTER TABLE wallet_members DROP COLUMN default_payment_method_id; PRAGMA user_version=8;`)
	mustExec(t, raw, `DROP INDEX transactions_wallet_month; ALTER TABLE transactions DROP COLUMN month; ALTER TABLE transactions DROP COLUMN invoice_due;
		ALTER TABLE payment_methods DROP COLUMN closing_day; ALTER TABLE payment_methods DROP COLUMN due_day; ALTER TABLE payment_methods DROP COLUMN issuer;
		ALTER TABLE payment_methods DROP COLUMN card_form; ALTER TABLE payment_methods DROP COLUMN last4; PRAGMA user_version=7;`)
	mustExec(t, raw, `DROP TABLE invite_codes; PRAGMA user_version=6;`)
	mustExec(t, raw, `DROP TRIGGER transactions_remember_deleted_occurrence; DROP TRIGGER settlements_remember_deleted_occurrence;
		DROP TABLE recurrence_skips; ALTER TABLE wallet_members DROP COLUMN default_share_bp; PRAGMA user_version=4;`)
	raw.Close()
	d, err = Open(path)
	if err != nil {
		t.Fatalf("reopening after the rollback: %v", err)
	}
	defer d.Close()
	var v, cols, invites int
	d.QueryRow(`PRAGMA user_version`).Scan(&v)
	d.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('wallet_members') WHERE name = 'default_share_bp'`).Scan(&cols)
	d.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'invite_codes'`).Scan(&invites)
	if v != latestVersion() || cols != 1 || invites != 1 {
		t.Fatalf("version %d, column %d, invite_codes %d; want %d, 1, 1", v, cols, invites, latestVersion())
	}
}

func TestInviteCodeUserDeletedKeepsTheCode(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO users (id, name, email, password_hash) VALUES (1, 'A', 'a@x', 'h')`)
	mustExec(t, d, `INSERT INTO invite_codes (code_hash, expires_at, used_at, used_by) VALUES (x'01', '2026-11-15T00:00:00Z', '2026-11-14T00:00:00Z', 1)`)
	mustExec(t, d, `DELETE FROM users WHERE id = 1`)
	var n int
	d.QueryRow(`SELECT COUNT(*) FROM invite_codes WHERE used_by IS NULL AND used_at IS NOT NULL AND created_at <> ''`).Scan(&n)
	if n != 1 {
		t.Fatal("deleting the user should keep the used code, with used_by set to NULL")
	}
}

func TestCardColumnsCheck(t *testing.T) {
	d := openTemp(t)
	mustExec(t, d, `INSERT INTO wallets (id, name) VALUES (1, 'W')`)
	mustExec(t, d, `INSERT INTO payment_methods (id, wallet_id, name, icon, closing_day, due_day, card_form, last4) VALUES (1, 1, 'C', 'x', 20, 27, 'virtual', '0042')`)
	for _, bad := range []string{`last4 = '12a4'`, `last4 = '12345'`, `closing_day = 0`, `due_day = 32`, `card_form = 'plastic'`} {
		if _, err := d.Exec(`UPDATE payment_methods SET ` + bad + ` WHERE id = 1`); err == nil {
			t.Errorf("%s should violate a CHECK", bad)
		}
	}
}

// TestRollbackFrom8 runs the rollbacks (12 to 11, 11 to 10, 10 to 9, 9 to 8, then 8 to 7) documented in docs/assistant.md, so it is known to work on a real database.
func TestRollbackFrom8(t *testing.T) {
	path := filepath.Join(testutil.TempDir(t), "t.db")
	seedV4(t, path)
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `UPDATE payment_methods SET closing_day = 20, due_day = 27, last4 = '1234', card_form = 'physical', issuer = 'X'`)
	mustExec(t, d, `UPDATE transactions SET invoice_due = '2026-11-27'`)
	mustExec(t, d, `UPDATE wallet_members SET default_payment_method_id = 1`)
	mustExec(t, d, `UPDATE wallets SET carry_from = '2026-12'`)
	mustExec(t, d, `UPDATE wallets SET carry_from = '2026-12' WHERE carry_from = 'first'; PRAGMA user_version=11;
		PRAGMA user_version=10;
		ALTER TABLE wallets DROP COLUMN carry_from; PRAGMA user_version=9;
		ALTER TABLE wallet_members DROP COLUMN default_payment_method_id; PRAGMA user_version=8;
		DROP INDEX transactions_wallet_month; ALTER TABLE transactions DROP COLUMN month; ALTER TABLE transactions DROP COLUMN invoice_due;
		ALTER TABLE payment_methods DROP COLUMN closing_day; ALTER TABLE payment_methods DROP COLUMN due_day; ALTER TABLE payment_methods DROP COLUMN issuer;
		ALTER TABLE payment_methods DROP COLUMN card_form; ALTER TABLE payment_methods DROP COLUMN last4; PRAGMA user_version=7;`)
	d.Close()
	d, err = Open(path) // migrates to the latest again
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	var n int
	d.QueryRow(`SELECT COUNT(*) FROM transactions WHERE month = '2026-10'`).Scan(&n)
	if n != 1 {
		t.Fatalf("after rollback and re-upgrade, %d transactions in 2026-10, want 1", n)
	}
}

// The monthly reads (summary totals and the month's list) must use the month index, not scan the wallet's history.
func TestMonthlyReadsUseTheMonthIndex(t *testing.T) {
	d := openTemp(t)
	for _, q := range []string{
		`SELECT kind, SUM(amount_cents) FROM transactions WHERE wallet_id = 1 AND month = '2026-11' AND date <= '2026-11-25' GROUP BY kind`,
		`SELECT id FROM transactions WHERE wallet_id = 1 AND month = '2026-11' ORDER BY date DESC, id DESC`,
	} {
		rows, err := d.Query(`EXPLAIN QUERY PLAN ` + q)
		if err != nil {
			t.Fatal(err)
		}
		var plan strings.Builder
		for rows.Next() {
			var id, parent, unused int
			var detail string
			rows.Scan(&id, &parent, &unused, &detail)
			plan.WriteString(detail + "; ")
		}
		rows.Close()
		if !strings.Contains(plan.String(), "transactions_wallet_month (wallet_id=? AND month=?") {
			t.Errorf("%s\nplan: %s", q, plan.String())
		}
	}
}
