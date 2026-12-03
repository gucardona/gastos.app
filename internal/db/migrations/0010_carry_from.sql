-- 0010: a wallet may carry each month's balance into the next, starting in carry_from (YYYY-MM); NULL = off, as before.
-- Only adds a nullable column: existing wallets keep NULL, so nothing changes until an owner turns it on. A rollback is
-- one DROP COLUMN.
ALTER TABLE wallets ADD COLUMN carry_from TEXT;
