# Subblock reconciliation design
Partial subblocks are provisional and must not be treated as final receipts.
For each payload_id/index, record observed_at, diff transactions and block hash if present.
When a sealed block is available, fetch eth_getBlockByNumber with transactions and
eth_getTransactionReceipt for candidate hashes. Compare inclusion, ordering, success,
gasUsed, effectiveGasPrice, first_seen_at and confirmed_at. Keep unmatched items
pending for at least 20 blocks; distinguish reorg, noninclusion and provider lag.
Mint detection uses allowlisted, verified ABI selectors; unknown 4-byte selectors
must be retained as unknown, not automatically classified as mint.
Never log wallet keys, signatures, allowlist proofs or raw auth headers.
