CREATE TABLE IF NOT EXISTS ink_execution_reservations (
 id text PRIMARY KEY,
 wallet text NOT NULL,
 chain_id bigint NOT NULL CHECK(chain_id=57073),
 nonce bigint NOT NULL CHECK(nonce>=0),
 contract text NOT NULL,
 reserved_wei numeric(78,0) NOT NULL CHECK(reserved_wei>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 status text NOT NULL CHECK(status IN ('reserved','signed','broadcast','confirmed','reverted','uncertain','cancelled')),
 tx_hash text UNIQUE,
 UNIQUE(wallet,chain_id,nonce)
);
-- A reservation must be created under a wallet-scoped transaction advisory lock.
-- Count unresolved reservations across days and today's settled costs before signing.
-- Never release an uncertain broadcast merely because its local deadline expired.
