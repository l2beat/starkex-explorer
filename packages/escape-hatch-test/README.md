# Escape Hatch Test

Exercises the dYdX escape hatch (forced withdrawal → freeze → `verifyEscape` → `escape` → `withdraw`) on a local [anvil](https://getfoundry.sh) fork of Ethereum mainnet.

## Requirements

- [Foundry](https://getfoundry.sh) (`anvil` on your `PATH`)
- `JSON_RPC_URL` pointing at an **archive** mainnet node. Public ones that worked in December 2026: `https://eth-mainnet.public.blastapi.io`, `https://rpc.mevblocker.io`.

## Scripts

- `pnpm test-escape` - run the automated test. It starts its own anvil fork on port 8555.
- `pnpm startfork BLOCK_NUMBER [anvil args]` - start a local anvil fork of mainnet at a specific block on port 8545, for example `pnpm startfork 17605965 --host 0.0.0.0`.
- `pnpm fork <command>` - drive the running fork (impersonate, set balances, mine the grace period, freeze…). Run it without a command to list the commands; see `src/ForkUtils.ts`.

## Environment variables

Copy `.env.example` to `.env`. It is prefilled with the dYdX mainnet addresses; the addresses of other exchanges are in `packages/backend/src/config/starkex`.

```bash
PERPETUAL_ADDRESS=
ESCAPE_VERIFIER_ADDRESS=
JSON_RPC_URL=
# optional, defaults to http://localhost:8545
FORK_RPC_URL=
```

`ESCAPE_VERIFIER_ADDRESS` is only needed for the automated test.

## Manual testing with local explorer

> [!IMPORTANT]
> To test it manually you need to have some funds to escape with on the chosen exchange.

1. Check latest block number synced with explorer:

```sql
select max(number) from blocks;
```

2. Start anvil with a forked mainnet at the block number from the previous step:

```bash
pnpm startfork BLOCK_NUMBER
```

3. Open another terminal in `packages/escape-hatch-test` for the `pnpm fork` commands below.

4. Go to Metamask, switch to the forked network:

```
Network name: Anvil Fork
RPC URL: http://localhost:8545
Chain ID: 31337
Currency symbol: ETH
```

5. Give yourself some ETH to test everything:

```bash
pnpm fork impersonate ETHEREUM_ADDRESS
pnpm fork set-balance ETHEREUM_ADDRESS ETH_AMOUNT
```

6. Run local explorer:

- Go to `packages/backend`
- Run `pnpm start:fork`
- Open `http://localhost:3000` in your browser

7. Right now the explorer should be connected to the forked network. So let's freeze the exchange.

   7.1. Using the UI
   - Go to the user page and submit a forced withdrawal
   - Run
     ```bash
     pnpm fork mine-grace-period
     ```
   - It mines 14 days into the future - after this period of not including the withdrawal in the state the exchange can be frozen.
   - After refresh you should see that the exchange is freezable.
   - Freeze the exchange by clicking the "Freeze" button.
   - After refresh you should see that the exchange is frozen.

   7.2. Using the command line
   - Run
     ```bash
     pnpm fork trigger-freezable
     ```
   - After you refresh the page you should see that the exchange is freezable. You can freeze by:
     ```bash
     pnpm fork freeze
     ```
   - After you refresh the page you should see that the exchange is frozen.

8. Go to your user page and start escaping.

> [!CAUTION]
> Make sure to reset the explorer to a specific block number when you are done with testing.

```sql
BEGIN;
    delete from blocks where number > ${blockNumber};
    delete from withdrawable_assets where block_number > ${blockNumber};
    delete from user_transactions where block_number > ${blockNumber};
    delete from transaction_status where block_number > ${blockNumber};
    delete from state_updates where block_number > ${blockNumber};
    delete from state_transitions where block_number > ${blockNumber};
    delete from preprocessed_user_statistics where block_number > ${blockNumber};
    delete from preprocessed_state_details where block_number > ${blockNumber};
    delete from sent_transactions where sent_transactions.mined_block_number > ${blockNumber} OR sent_transactions.mined_block_number IS NULL;
    update key_values SET value = ${blockNumber} where key = 'lastBlockNumberSynced';
    update key_values SET value = 'not-frozen' where key = 'freezeStatus';
COMMIT;
```
