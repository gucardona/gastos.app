-- 0012: carry_from may be 'first', the wallet's first month with a transaction, read when the balance is computed so it
-- follows older data imported later. Wallets on the 2026-12 default of 0011 move to it; a wallet that is off stays off.
-- Rolling back to 11: UPDATE wallets SET carry_from = '2026-12' WHERE carry_from = 'first'.
UPDATE wallets SET carry_from = 'first' WHERE carry_from = '2026-12';
