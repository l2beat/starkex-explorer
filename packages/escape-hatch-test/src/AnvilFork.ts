import { ChildProcess, spawn } from 'child_process'
import { providers, utils } from 'ethers'

export interface AnvilForkOptions {
  forkUrl: string
  forkBlockNumber: number
  port: number
}

// A mainnet fork served by anvil, plus the anvil RPC calls the escape hatch
// tests need (impersonation, balances, time travel). Either spawns its own
// anvil (automated test) or attaches to a running one (manual testing).
export class AnvilFork {
  readonly provider: providers.JsonRpcProvider

  private constructor(
    rpcUrl: string,
    private readonly anvil?: ChildProcess
  ) {
    this.provider = new providers.JsonRpcProvider(rpcUrl)
  }

  static async start(options: AnvilForkOptions) {
    const anvil = spawn(
      'anvil',
      [
        '--fork-url',
        options.forkUrl,
        '--fork-block-number',
        String(options.forkBlockNumber),
        '--port',
        String(options.port),
        '--silent',
      ],
      { stdio: 'inherit' }
    )
    const spawnError = new Promise<never>((_, reject) =>
      anvil.on('error', (error) =>
        reject(
          new Error(
            `Could not start anvil (${error.message}). Install Foundry: https://getfoundry.sh`
          )
        )
      )
    )
    const fork = new AnvilFork(`http://127.0.0.1:${options.port}`, anvil)
    try {
      await Promise.race([fork.waitUntilReachable(), spawnError])
    } catch (error) {
      fork.stop()
      throw error
    }
    return fork
  }

  static connect(rpcUrl: string) {
    return new AnvilFork(rpcUrl)
  }

  stop() {
    this.anvil?.kill()
  }

  async impersonateAccount(address: string) {
    await this.provider.send('anvil_impersonateAccount', [address])
  }

  async setBalance(address: string, wei: bigint) {
    await this.provider.send('anvil_setBalance', [address, utils.hexValue(wei)])
  }

  async mine(blocks: number, intervalSeconds: number) {
    await this.provider.send('anvil_mine', [
      utils.hexValue(blocks),
      utils.hexValue(intervalSeconds),
    ])
  }

  private async waitUntilReachable() {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (this.anvil?.exitCode != null) {
        throw new Error(`anvil exited with code ${this.anvil.exitCode}`)
      }
      try {
        await this.provider.getBlockNumber()
        return
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
    throw new Error('anvil did not become reachable')
  }
}
