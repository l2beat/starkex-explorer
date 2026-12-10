import { ethers } from 'ethers'

import { AnvilFork } from './AnvilFork'

export const PERPETUAL_ABI = [
  'function isFrozen() public view returns (bool)',
  'function forcedWithdrawalRequest(uint256,uint256,uint256,bool) external',
  'function freezeRequest(uint256,uint256,uint256) external',
  'function escape(uint256,uint256,uint256) external',
  'function withdraw(uint256,uint256) external',
  'function FREEZE_GRACE_PERIOD() view returns (uint256)',
  'event LogWithdrawalAllowed(uint256 ownerKey, uint256 assetType, uint256 nonQuantizedAmount, uint256 quantizedAmount)',
]

// dYdX position #1 has funds at the fork block used by the automated test.
export const FORCED_WITHDRAWAL = {
  positionId: 1,
  starkKey:
    '0x027cda895fbaa174bf10c8e0f57561fa9aa6a93cfec32b87f1bdfe55a161e358',
  ethereumAddress: '0x271bdA3c58B9C1e6016d1256Dad1C8C3Ca0590eF',
  quantizedAmount: 10n * 10n ** 6n,
}

// Typed view of the ABI above; ethers v5 contracts are untyped otherwise.
interface PerpetualContract {
  isFrozen(): Promise<boolean>
  FREEZE_GRACE_PERIOD(): Promise<ethers.BigNumber>
  forcedWithdrawalRequest(
    starkKey: string,
    positionId: number,
    quantizedAmount: bigint,
    premiumCost: boolean
  ): Promise<ethers.ContractTransaction>
  freezeRequest(
    starkKey: string,
    positionId: number,
    quantizedAmount: bigint
  ): Promise<ethers.ContractTransaction>
}

interface Erc20Contract {
  balanceOf(owner: string): Promise<ethers.BigNumber>
}

const USDC_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const ERC20_ABI = [
  'function balanceOf(address _owner) public view returns (uint256 balance)',
]

// Operations for manually driving a forked exchange into the frozen state
// while clicking through a local explorer.
export class ForkUtils {
  constructor(
    private readonly fork: AnvilFork,
    private readonly perpetualAddress: string
  ) {}

  async getBlockNumber() {
    return this.fork.provider.getBlockNumber()
  }

  async isFrozen() {
    return this.getPerpetualContract().isFrozen()
  }

  async impersonateAccount(address: string) {
    await this.fork.impersonateAccount(address)
  }

  async setBalanceOf(address: string, ethAmount: bigint) {
    await this.fork.setBalance(address, ethAmount * 10n ** 18n)
  }

  async getUSDCBalance(address: string) {
    const usdc = new ethers.Contract(
      USDC_ADDRESS,
      ERC20_ABI,
      this.fork.provider
    ) as unknown as Erc20Contract
    return usdc.balanceOf(address)
  }

  async triggerFreezable() {
    await this.impersonateAccount(FORCED_WITHDRAWAL.ethereumAddress)
    await this.setBalanceOf(FORCED_WITHDRAWAL.ethereumAddress, 5n)
    const premiumCost = false
    const tx = await this.getPerpetualContractAsUser().forcedWithdrawalRequest(
      FORCED_WITHDRAWAL.starkKey,
      FORCED_WITHDRAWAL.positionId,
      FORCED_WITHDRAWAL.quantizedAmount,
      premiumCost
    )
    await tx.wait()
    await this.mineGracePeriod()
  }

  async mineBlock() {
    await this.fork.mine(1, 1)
  }

  async mineGracePeriod() {
    const freezeGracePeriod = (
      await this.getPerpetualContract().FREEZE_GRACE_PERIOD()
    ).toNumber()
    await this.fork.mine(2, freezeGracePeriod)
  }

  async freeze() {
    const tx = await this.getPerpetualContractAsUser().freezeRequest(
      FORCED_WITHDRAWAL.starkKey,
      FORCED_WITHDRAWAL.positionId,
      FORCED_WITHDRAWAL.quantizedAmount
    )
    await tx.wait()
  }

  private getPerpetualContract(
    signerOrProvider: ethers.Signer | ethers.providers.Provider = this.fork
      .provider
  ) {
    return new ethers.Contract(
      this.perpetualAddress,
      PERPETUAL_ABI,
      signerOrProvider
    ) as unknown as PerpetualContract
  }

  private getPerpetualContractAsUser() {
    return this.getPerpetualContract(
      this.fork.provider.getSigner(FORCED_WITHDRAWAL.ethereumAddress)
    )
  }
}
