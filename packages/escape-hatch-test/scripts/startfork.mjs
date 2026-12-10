// Starts a local anvil node that forks mainnet from the given block number.
// Chain id 31337 is what the backend's HARDHAT_FORK config expects.
// Extra arguments go to anvil, e.g. --port 8546 or --host 0.0.0.0
import { spawn } from 'node:child_process'

const [blockNumber, ...anvilArgs] = process.argv.slice(2)
const rpcUrl = process.env.JSON_RPC_URL

if (!rpcUrl) fail('Please set the JSON_RPC_URL environment variable')
if (!blockNumber) fail('Please provide a parameter for the fork block number')

const anvil = spawn(
  'anvil',
  [
    '--fork-url',
    rpcUrl,
    '--fork-block-number',
    blockNumber,
    '--chain-id',
    '31337',
    ...anvilArgs,
  ],
  { stdio: 'inherit' }
)
anvil.on('error', () =>
  fail('anvil not found. Install Foundry: https://getfoundry.sh')
)
anvil.on('exit', (code) => process.exit(code ?? 1))

function fail(message) {
  console.error(message)
  process.exit(1)
}
