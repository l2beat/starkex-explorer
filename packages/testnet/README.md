# @explorer/testnet

## Scripts

- `pnpm build` - build the smart contracts
- `pnpm dev` - start the application using _esbuild-register_
- `pnpm format` - check if formatting is correct with prettier
- `pnpm format:fix` - run prettier automatic formatter
- `pnpm lint` - check if the code satisfies the eslint configuration
- `pnpm lint:fix` - run eslint automatic fixer
- `pnpm typecheck` - check if the code satisfies the typescript compiler

## Setup

To run or develop the testnet you need to install and build its dependencies. You can do it by running the following commands in the repository root:

```
pnpm install
pnpm build
pnpm --filter @explorer/testnet build
```

The root `pnpm build` skips the testnet; the last command compiles its contracts. `pnpm dev` starts a local chain with [anvil](https://getfoundry.sh), so Foundry needs to be installed.

Assuming that you already have set up backend before, you should create a separate database for using testnet.

```
docker exec -it state_explorer_postgres psql -U postgres -c 'CREATE DATABASE testnet'
```

Once you have everything, modify a `.env` file of backend package with the following contents:

```diff
-LOCAL_DB_URL=postgresql://postgres:password@localhost:5432/local
+LOCAL_DB_URL=postgresql://postgres:password@localhost:5432/testnet
```

After everything is set up, you should add testnet network to metamask. To do so, log in to your metamask, click current connected network and click "Add network", then scroll down and select "Add network manually". Paste these values:

```
New RPC URL: http://127.0.0.1:8545
Chain ID: 1337
Currency symbol: ETH
```

Next, you should import one of the accounts to your metamask. You can find the private keys in the src/constants.ts file. Just choose one and add it to your metamask.

**BE AWARE OF THE FACT THAT THIS ACCOUNT CAN BE USED BY ANYONE SO KEEP IN MIND TO NOT TRANSFER ANY MONEY TO IT**

Testnet does not save current state after terminating it, it starts all over again. So you probably need to drop all tables from testnet database.
You are now good to go. Launch the testnet and backend packages, switch your metamask network to the one you have added and open page served by the backend.
