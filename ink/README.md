# Ink NFT-only experimental module
Ink mainnet chain ID: 57073. **No token swaps, auto-buy, or launch sniping.**
This module is isolated from Robinhood's production paths; it does not change existing live behavior.

## Setup
Run `npm install`, then `node --test ink/ink.test.js`.
Run `node ink/benchmark.js https://rpc-gel.inkonchain.com https://rpc-qnd.inkonchain.com` to measure the actual endpoint latency **from the machine executing the command**.
Run the same command on machines in Amsterdam, Frankfurt, and London to compare regions; never attribute a local measurement to those cities.

## Mint integration
Use `validateMint({contract,data,valueEth,quantity})` with **verified contract calldata** for a specific mint, then `connectInk()` and `preflight(provider,tx,{maxTotalEth})` before any broadcast. `broadcastMint` requires `send:true` and a signing wallet. The default is non-broadcast. Never store private keys in GitHub or CI.

`watchMintState` polls a specified read-only contract method for state changes. It is a building block, not automatic mint-open detection for arbitrary contracts; the caller must supply ABI, method, and arguments. Current polling is sequential, and should be replaced with WebSocket/subblock listeners where supported and measured.

## Benchmark limitations
RPC HTTP round trips are not transaction acceptance times. A real regional comparison requires runners in each region, and a live mint inclusion test requires an authorized test transaction and funds. Private RPC endpoints can be supplied as CLI arguments but avoid putting secrets into public CI logs.
