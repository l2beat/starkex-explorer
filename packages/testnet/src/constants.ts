import { AssetHash, StarkKey } from '@explorer/types'

// USDC, the collateral asset of config/starkex/dydx-local.ts in the backend.
export const COLLATERAL_ASSET_TYPE = AssetHash(
  '0x02893294412a4c8f915f75892b395ebbf6859ec246ec365c3b1f56f47c3a0a5d'
)

export const DEPLOYER_PK =
  '0x6a322c72ee727fc52a670cf870a66464fea9c2608377ec8e4eff63f845614046'

export const ALICE_PK =
  '0x2cd0de8e8e86f9a151593d6ee0d72627418633915f912e57a58259977b39dcdc'
export const ALICE_STARK_KEY = StarkKey(
  '0a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a'
)

export const BOB_PK =
  '0x89799382ccb9177adb9d1c7a0e2c75e36c51a329a31f34e2f27481a97e292dde'
export const BOB_STARK_KEY = StarkKey(
  '0b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b'
)

export const CHARLIE_PK =
  '0x6a0bcfc4dab6ebd6c5b2333cd2bf42c1a0cafabf21136aadcfa04896249c9c0c'
export const CHARLIE_STARK_KEY = StarkKey(
  '0c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c'
)

export const PRIVATE_KEYS = [DEPLOYER_PK, ALICE_PK, BOB_PK, CHARLIE_PK]
