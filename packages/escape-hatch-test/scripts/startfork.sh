#!/bin/bash
# ------------------------------------------------------------------
# Starts a local anvil node that forks mainnet from the specified block number.
# Chain id 31337 is what the backend's HARDHAT_FORK config expects.
# ------------------------------------------------------------------
set -euo pipefail

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

if [ -z "${JSON_RPC_URL:-}" ]; then
  echo ""
  echo "Please set the JSON_RPC_URL environment variable"
  echo ""
  exit 1
fi

if [ $# -eq 0 ]; then
  echo ""
  echo "Please provide a parameter for the fork block number"
  echo ""
  exit 1
fi

if ! command -v anvil > /dev/null; then
  echo "anvil not found. Install Foundry: https://getfoundry.sh"
  exit 1
fi

# Extra arguments go to anvil, e.g. --port 8546 or --host 0.0.0.0
exec anvil --fork-url "$JSON_RPC_URL" --fork-block-number "$1" --chain-id 31337 "${@:2}"
