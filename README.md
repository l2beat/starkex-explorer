# dYdX State Explorer

This tool will show decoded calldata stored on Ethereum L1 by the dYdX rollup. It will also allow users to perform forced exits and trades by sending an L1 transaction.

## License

The codebase is licensed under the MIT License. The L2BEAT logo, the dYdX mark, the StarkWare mark and the StarkEx mark are not licensed under the MIT license.

dYdX and StarkWare have granted a revocable, non-exclusive, non-transferable, non-sublicensable, royalty-free and worldwide license to use the dYdX mark, the StarkWare mark and the StarkEx mark for the limited purpose of reflecting that the State Explorer pertains to the dYdX perpetuals protocol on StarkEx.

## Contributing

Make sure that you have the required dependencies installed:

- [node.js](https://nodejs.org/en/) - version 24 (see `.nvmrc`)
- [pnpm](https://pnpm.io/installation) - the version pinned in `package.json` (`packageManager`). Running `corepack enable` once picks it up automatically.
- [Foundry](https://getfoundry.sh) - only for `packages/testnet`, `packages/e2e` and `packages/escape-hatch-test`, which run a local chain with `anvil`

This repository is a pnpm workspace consisting of these projects:

- `packages/backend` - [README.md](./packages/backend/README.md)
- `packages/frontend`
- `packages/crypto`
- `packages/encoding`
- `packages/shared`
- `packages/state`
- `packages/types`
- `packages/testnet` - [README.md](./packages/testnet/README.md)
- `packages/escape-hatch-test` - [README.md](./packages/escape-hatch-test/README.md)
- `packages/e2e` - [README.md](./packages/e2e/README.md)

## Setup

To run or develop, you need to install and build the dependencies. You can do it by running the following commands in the repository root:

```
pnpm install
pnpm build
```

pnpm refuses dependency versions published less than 7 days ago and only runs install scripts of packages allowed in `pnpm-workspace.yaml`. Both are deliberate supply-chain safeguards.
