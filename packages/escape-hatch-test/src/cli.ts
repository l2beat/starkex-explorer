import { getEnv } from '@l2beat/backend-tools'

import { AnvilFork } from './AnvilFork'
import { ForkUtils } from './ForkUtils'

// Runs ForkUtils operations against the fork started by `pnpm startfork`.
const USAGE = `Usage: pnpm fork <command>

Commands:
  block-number
  is-frozen
  impersonate <address>
  set-balance <address> <eth>
  usdc-balance <address>
  mine-block
  mine-grace-period
  trigger-freezable
  freeze`

async function main(args: string[]) {
  const env = getEnv()
  const fork = AnvilFork.connect(
    env.string('FORK_RPC_URL', 'http://localhost:8545')
  )
  const utils = new ForkUtils(fork, env.string('PERPETUAL_ADDRESS'))
  const [command, ...params] = args

  switch (command) {
    case 'block-number':
      return utils.getBlockNumber()
    case 'is-frozen':
      return utils.isFrozen()
    case 'impersonate':
      return utils.impersonateAccount(requireParam(params, 0, 'address'))
    case 'set-balance':
      return utils.setBalanceOf(
        requireParam(params, 0, 'address'),
        BigInt(requireParam(params, 1, 'eth'))
      )
    case 'usdc-balance':
      return (
        await utils.getUSDCBalance(requireParam(params, 0, 'address'))
      ).toString()
    case 'mine-block':
      return utils.mineBlock()
    case 'mine-grace-period':
      return utils.mineGracePeriod()
    case 'trigger-freezable':
      return utils.triggerFreezable()
    case 'freeze':
      return utils.freeze()
    default:
      throw new Error(USAGE)
  }
}

function requireParam(params: string[], index: number, name: string) {
  const value = params[index]
  if (value === undefined) {
    throw new Error(`Missing <${name}>\n\n${USAGE}`)
  }
  return value
}

main(process.argv.slice(2)).then(
  (result) => {
    if (result !== undefined) console.log(result)
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
)
