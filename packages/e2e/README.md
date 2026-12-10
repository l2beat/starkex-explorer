# @explorer/e2e

Browser end-to-end test of the explorer. It starts the local testnet
(`packages/testnet`, on anvil) and the built backend against a fresh Postgres
database, then drives headless Chromium with a mock MetaMask through seven
scenarios:

1. `smoke` - about 45 pages render without errors; probe paths (404s, redirects) never return 5xx.
2. `connect` - connecting the wallet, switching accounts, disconnecting.
3. `registration` - deriving a stark key with the frontend's recovery code and registering it.
4. `forcedWithdrawal` - a forced withdrawal through SENT → MINED → INCLUDED, then the withdrawal it unlocks.
5. `forcedTrade` - an offer, its acceptance by the counterparty, and the forced trade through to INCLUDED.
6. `freeze` - an ignored forced withdrawal makes the exchange freezable; freezing it and opening the escape hatch.
7. `finalSmoke` - the smoke pass again, now with forced transactions on the chain.

CI runs it on every pull request (the `e2e` job in `.github/workflows/ci.yml`).

## Running locally

You need Foundry (`anvil` on your `PATH`), a Postgres server, and a built repo:

```
pnpm install
pnpm build
pnpm --filter @explorer/e2e install-browser
docker run -d --name e2e-postgres -e POSTGRES_PASSWORD=password -p 5432:5432 postgres:16
pnpm test:e2e
```

Ports 8545 (testnet RPC), 8547 (testnet control) and 3401 (backend) must be
free, so stop a running `pnpm dev` testnet first. Run `pnpm test:e2e --help`
for the options; `--scenarios smoke,connect` runs a subset and `--headed` shows
the browser (it needs the full Chromium:
`pnpm --filter @explorer/e2e exec playwright install chromium`). Each run creates and drops its own database.

Results go to `packages/e2e/out`: `report.json` (status, timings and details
per scenario, plus every wallet request), `pages/*.html` (the HTML of every
page visited), `testnet.log`, `backend.log`, and `failure-*.png` screenshots of
the open pages when a scenario fails.

## How it stays deterministic

The testnet simulation draws random trades every 60 seconds of wall clock.
`src/testnet-hooks.cjs` is preloaded into the testnet process and replaces
that with a seeded `Math.random` (`--seed`, default 2), a virtual clock, and
simulation ticks that the harness triggers over HTTP. The harness refuses to
run if a hook did not engage, which happens if `Simulation.ts` or
`StateUpdater.ts` is renamed. Seed 1 leaves alice with negative collateral,
which disables the forced withdrawal button.

## Known issues

`KNOWN_ISSUES` in `src/run.mjs` lists real app bugs the test reaches. A page
failing only because of one is reported under `knownIssuesHit` in
`report.json` instead of failing the run. Delete the entry once the bug is fixed.
