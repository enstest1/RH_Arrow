-- Only confirmed outcomes; compare matched launch cohorts.
SELECT payload->>'strategy' AS strategy,payload->>'launchId' AS launch_id,
 count(*) AS attempts,
 count(*) FILTER (WHERE payload->>'status'='mint_confirmed') AS successes,
 avg((payload->>'feeWei')::numeric) AS mean_fee_wei,
 percentile_cont(0.95) WITHIN GROUP (ORDER BY (payload->>'observedToReceiptMs')::numeric) AS p95_observed_to_receipt_ms
FROM ink_telemetry WHERE event_type='mint_outcome' AND payload ? 'strategy' AND payload ? 'launchId'
GROUP BY 1,2 HAVING count(*)>=10;
