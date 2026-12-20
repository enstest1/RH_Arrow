# Ink NFT monitoring — read-only
Run: `node ink/monitor.js`. Required dependencies: `npm install`.
Environment: `INK_RPC_URL` (default official public Ink RPC), `INK_WSS_URL` (optional; provider must support eth_subscribe), `INK_NFT_CONTRACT` (optional address), `MONITOR_INTERVAL_MS` (default 5000).

JSONL stdout records RPC latency, block age, gaps, gas/base fee, transaction counts, contract bytecode/balance, websocket head events, reconnection, idle/pong and errors. No wallet keys, signing, or trading.

**Limitations:** This first monitor records events in service logs, not durable database storage. A contract-specific mint phase requires its verified ABI and method; bytecode/balance are not mint eligibility. The current RPC poll cadence cannot detect every subblock. WSS URL must be configured separately. Timestamp age includes clock skew and block timestamp semantics. It is not proof of sequencer proximity.

**Next instrumentation:** persistent PostgreSQL event store with retention, provider comparative probes, contract phase ABI adapters, block receipt replay, clock sync, structured latency traces, and dashboard. Use no wallet credentials in monitor. Avoid logging signed transactions, cookies or allowlist proofs.
