import { ChildProcess, spawn } from 'child_process'
import { providers, utils, Wallet } from 'ethers'

import { PRIVATE_KEYS } from './constants'

const PORT = 8545
const CHAIN_ID = 1337
const INITIAL_BALANCE = utils.parseEther('1234')

export async function setupAnvil() {
  const anvil = startAnvil()
  const provider = new providers.JsonRpcProvider(`http://127.0.0.1:${PORT}`)
  await waitUntilReachable(provider)
  await fundWallets(provider)
  return { provider, anvil }
}

function startAnvil(): ChildProcess {
  const anvil = spawn(
    'anvil',
    ['--port', String(PORT), '--chain-id', String(CHAIN_ID), '--silent'],
    { stdio: 'inherit' }
  )
  anvil.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      console.error(
        'anvil not found. Install Foundry (https://getfoundry.sh) to run the testnet.'
      )
    } else {
      console.error(error)
    }
    process.exit(1)
  })
  anvil.on('exit', (code) => {
    console.error(`anvil exited with code ${code ?? 'null'}`)
    process.exit(1)
  })
  const stopAnvil = () => {
    anvil.removeAllListeners('exit')
    anvil.kill()
  }
  process.on('exit', stopAnvil)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stopAnvil()
      process.exit(0)
    })
  }
  return anvil
}

async function waitUntilReachable(provider: providers.JsonRpcProvider) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      await provider.getBlockNumber()
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  throw new Error(`anvil did not start on port ${PORT}`)
}

async function fundWallets(provider: providers.JsonRpcProvider) {
  for (const privateKey of PRIVATE_KEYS) {
    await provider.send('anvil_setBalance', [
      new Wallet(privateKey).address,
      utils.hexValue(INITIAL_BALANCE),
    ])
  }
}
