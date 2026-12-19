-- Example regional comparative analytics from JSON telemetry events
SELECT source, payload->>'region' AS region, payload->>'host' AS host, payload->>'mode' AS connection_mode,
count(*) AS samples, percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'p50')::numeric) AS median_reported_p50_ms
FROM ink_telemetry WHERE event_type='geo_rpc_probe' AND payload ? 'p50'
GROUP BY 1,2,3,4 ORDER BY median_reported_p50_ms;
-- Mint strategy scores must use matched cohorts by contract, launch and eligibility;
-- do not compare unrelated mints or treat correlation as proof of speed advantage.
