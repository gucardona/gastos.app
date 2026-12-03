-- 0011: carrying the balance is on by default. Wallets that have it off start carrying in 2026-12, the month this
-- shipped; a wallet already on keeps its own start. Only fills carry_from, so an owner can turn it off again in the
-- app, and rolling back to version 10 is just lowering the mark.
UPDATE wallets SET carry_from = '2026-12' WHERE carry_from IS NULL;
