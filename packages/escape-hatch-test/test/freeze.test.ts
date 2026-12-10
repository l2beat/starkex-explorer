import { getEnv } from '@l2beat/backend-tools'
import { expect } from 'earl'
import { ethers } from 'ethers'

import { AnvilFork } from '../src/AnvilFork'
import { FORCED_WITHDRAWAL, PERPETUAL_ABI } from '../src/ForkUtils'
import {
  MERKLE_PROOF_FOR_POSITION_1,
  NEW_STATE_FROM_CAIRO_OUTPUT,
} from './fixtures'

// The fixtures were generated from the state at this block.
const FORK_BLOCK_NUMBER = 17605965
const USDC_CONTRACT = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const USDC_ASSET_TYPE =
  '0x02893294412a4c8f915f75892b395ebbf6859ec246ec365c3b1f56f47c3a0a5d'
// Away from 8545 so the test can run next to a manual-testing fork.
const TEST_FORK_PORT = 8555

// This test triggers a DYDX freeze and funds escape by:
// - forking the mainnet with anvil
// - impersonating owner of position #1
// - sending forcedWithdrawalRequest
// - waiting over 14 days (by mining blocks on the fork) to trigger freeze conditions
// - sending freezeRequest()
// - sending verifyEscape()
// - sending escape()
// - sending withdraw()
// - checking that the funds were transfered to the user's account
// and performs some additional checks along the way
describe('freeze functionality', function () {
  const env = getEnv()
  let startedFork: AnvilFork | undefined

  before(async function () {
    startedFork = await AnvilFork.start({
      forkUrl: env.string('JSON_RPC_URL'),
      forkBlockNumber: FORK_BLOCK_NUMBER,
      port: TEST_FORK_PORT,
    })
  })

  after(function () {
    startedFork?.stop()
  })

  it('should trigger freeze and escape successfully', async function () {
    const perpetualAddress = env.string('PERPETUAL_ADDRESS')
    const escapeVerifierAddress = env.string('ESCAPE_VERIFIER_ADDRESS')
    const fork = startedFork!
    const provider = fork.provider

    expect(await provider.getBlockNumber()).toEqual(FORK_BLOCK_NUMBER)
    const perpetualContract = new ethers.Contract(
      perpetualAddress,
      PERPETUAL_ABI,
      provider
    )

    // The exchange should not be frozen
    expect(await perpetualContract.isFrozen()).toEqual(false)
    console.log('Exchange is not frozen')

    const { starkKey, ethereumAddress, positionId, quantizedAmount } =
      FORCED_WITHDRAWAL
    const premiumCost = false

    await fork.impersonateAccount(ethereumAddress)
    // Give them some eth for gas
    await fork.setBalance(ethereumAddress, 5n * 10n ** 18n)
    console.log('Gave user some ETH', ethereumAddress)

    const signer = provider.getSigner(ethereumAddress)
    const perpetualContractWithSigner = perpetualContract.connect(signer)
    await (
      await perpetualContractWithSigner.forcedWithdrawalRequest(
        starkKey,
        positionId,
        quantizedAmount,
        premiumCost
      )
    ).wait()
    console.log('Sent forcedWithdrawalRequest')

    // Send freeze request (it should fail, it's too soon)
    await expect(
      perpetualContractWithSigner.freezeRequest(
        starkKey,
        positionId,
        quantizedAmount
      )
    ).toBeRejected()

    // Make sure the freeze grace period is 14 days
    const freezeGracePeriod = (
      await perpetualContract.FREEZE_GRACE_PERIOD()
    ).toNumber()
    expect(freezeGracePeriod).toEqual(14 * 24 * 60 * 60)

    // Mine 15 blocks with 1 day interval (14 days is the limit to freeze)
    // (the first block is mined with standard interval, so we mine +1)
    await fork.mine(15, 24 * 60 * 60)
    console.log('Mined 15 blocks (grace period)')

    // Send freeze request (it should work now)
    await (
      await perpetualContractWithSigner.freezeRequest(
        starkKey,
        positionId,
        quantizedAmount
      )
    ).wait()
    console.log('Sent freezeRequest')

    // The exchange should be frozen now!
    expect(await perpetualContract.isFrozen()).toEqual(true)
    console.log('Exchange is frozen')

    // Send a verifyEscape request for position #1
    const escapeVerifierAbi = [
      'function identify() external pure returns (string)',
      'function verifyEscape(uint256[],uint256,uint256[]) external',
      'event LogEscapeVerified(uint256 publicKey, int256 withdrawalAmount, bytes32 sharedStateHash, uint256 positionId)',
    ]
    const escapeVerifierWithSigner = new ethers.Contract(
      escapeVerifierAddress,
      escapeVerifierAbi,
      signer
    )
    const verifyEscapeReceipt = await (
      await escapeVerifierWithSigner.verifyEscape(
        MERKLE_PROOF_FOR_POSITION_1,
        0,
        NEW_STATE_FROM_CAIRO_OUTPUT
      )
    ).wait()
    console.log('Sent verifyEscape')
    const verifyEscapeLogs = await provider.getLogs({
      fromBlock: verifyEscapeReceipt.blockNumber,
      toBlock: verifyEscapeReceipt.blockNumber,
      address: escapeVerifierAddress,
      topics: [
        ethers.utils.id('LogEscapeVerified(uint256,int256,bytes32,uint256)'),
      ],
    })
    expect(verifyEscapeLogs.length).toEqual(1)
    const parsedVerifyEscapeLog = escapeVerifierWithSigner.interface.parseLog(
      verifyEscapeLogs[0]!
    )
    expect(parsedVerifyEscapeLog.args.publicKey.toHexString()).toEqual(starkKey)
    expect(parsedVerifyEscapeLog.args.positionId.toNumber()).toEqual(positionId)

    const escapeWithdrawalAmount: bigint =
      parsedVerifyEscapeLog.args.withdrawalAmount.toBigInt()
    expect(escapeWithdrawalAmount).toEqual(21899778005454n) // this is the amount at block number 17605965

    // Just make sure that sending wrong merkle proof fails
    const wrongMerkleProof = [...MERKLE_PROOF_FOR_POSITION_1]
    wrongMerkleProof[20] = '0x1234'
    await expect(
      escapeVerifierWithSigner.verifyEscape(
        wrongMerkleProof,
        0,
        NEW_STATE_FROM_CAIRO_OUTPUT
      )
    ).toBeRejected()

    // Now that verifyEscape() is done, we can call escape()

    // Make sure escape with wrong params (amount) fails
    await expect(
      perpetualContractWithSigner.escape(
        starkKey,
        positionId,
        escapeWithdrawalAmount - 1n
      )
    ).toBeRejected()

    // Perform the correct escape
    const escapeReceipt = await (
      await perpetualContractWithSigner.escape(
        starkKey,
        positionId,
        escapeWithdrawalAmount
      )
    ).wait()
    console.log('Sent escape')

    // Calling escape above should have emitted this event
    const escapeLogs = await provider.getLogs({
      fromBlock: escapeReceipt.blockNumber,
      toBlock: escapeReceipt.blockNumber,
      address: perpetualAddress,
      topics: [
        ethers.utils.id(
          'LogWithdrawalAllowed(uint256,uint256,uint256,uint256)'
        ),
      ],
    })
    expect(escapeLogs.length).toEqual(1)
    const parsedEscapeLog = perpetualContractWithSigner.interface.parseLog(
      escapeLogs[0]!
    )
    expect(parsedEscapeLog.args.ownerKey.toHexString()).toEqual(starkKey)
    expect(parsedEscapeLog.args.quantizedAmount.toBigInt()).toEqual(
      escapeWithdrawalAmount
    )
    expect(parsedEscapeLog.args.assetType.toHexString()).toEqual(
      USDC_ASSET_TYPE
    )

    // Make sure the same escape can't be repeated
    await expect(
      perpetualContractWithSigner.escape(
        starkKey,
        positionId,
        escapeWithdrawalAmount
      )
    ).toBeRejected()

    const usdcContract = new ethers.Contract(
      USDC_CONTRACT,
      ['function balanceOf(address) external view returns (uint256)'],
      provider
    )
    const usdcBalanceBefore = (
      await usdcContract.balanceOf(ethereumAddress)
    ).toBigInt()
    expect(usdcBalanceBefore).toEqual(0n)
    console.log('USDC balance before', usdcBalanceBefore)

    // Withdraw the funds to the user's account
    await (
      await perpetualContractWithSigner.withdraw(starkKey, USDC_ASSET_TYPE)
    ).wait()
    console.log('Sent withdraw')

    // Make sure the funds were transfered
    const usdcBalanceAfter = (
      await usdcContract.balanceOf(ethereumAddress)
    ).toBigInt()
    expect(usdcBalanceAfter).toEqual(escapeWithdrawalAmount)
    console.log('USDC balance after', usdcBalanceAfter)

    // Try to withdraw again, it should not transfer any funds
    await (
      await perpetualContractWithSigner.withdraw(starkKey, USDC_ASSET_TYPE)
    ).wait()

    const usdcBalanceAfterAgain = (
      await usdcContract.balanceOf(ethereumAddress)
    ).toBigInt()
    expect(usdcBalanceAfterAgain).toEqual(escapeWithdrawalAmount)
  })
})
