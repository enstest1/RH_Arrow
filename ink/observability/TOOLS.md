# Ink NFT observability stack
Official stream: wss://subblocks.inkonchain.com/ws (partial payloads roughly every 200ms).
Grafana: https://github.com/grafana/grafana
Prometheus: https://github.com/prometheus/prometheus
RPC exporter: https://github.com/smartcontractkit/Blockchain-RPC-Exporter
OpenTelemetry JS: https://github.com/open-telemetry/opentelemetry-js
RPC Snooper: https://github.com/ethpandaops/rpc-snooper

The Compose stack is a local/private reference deployment, **not automatically running on Railway**. Prometheus target host.docker.internal must be replaced with an accessible private service address for your environment. Never expose Prometheus/Grafana to the public without authentication.

RPC Exporter is a separate Python service with its own config; install after verifying upstream compatibility and avoid treating its early-stage measurements as authoritative. OpenTelemetry JS should be instrumented in the mint executor and export to an authenticated OTLP collector; installing the package alone does not create traces. RPC Snooper is a diagnostic proxy that can log raw JSON bodies, so keep it **off the production signing/broadcast path** and use only with sanitized traffic. These three are documented integration targets, not yet deployed services.

Ink monitor provides /metrics on METRICS_PORT (default 9090), but counters must be wired to events before charts will show data. The subblocks stream is preconfirmation only; reconcile with sealed blocks before making outcome claims. The monitor logs JSONL to Railway, not durable event storage. WSS and HTTP RPC use distinct connections; warm-connection benefit must be measured empirically.
