// Runs the frontend's own dYdX stark key recovery
// (packages/frontend/src/scripts/keys/recovery.ts), answering window.ethereum
// with a local ethers signer.
//
// Why: in dYdX mode /users/recover always redirects to /users/not-associated,
// so the browser never reaches the recovery button. This still runs the exact
// client code (elliptic, keccak, typed-data payload) that would run there, and
// its result feeds the registration flow in the browser.
//
// usage: node derive-stark-key.cjs <privateKey> <chainId>
// prints: JSON { account, starkKey, registration, requests: [...] }
'use strict'

require('esbuild-register')
const path = require('path')
const { Wallet } = require('ethers')

const [privateKey, chainId] = process.argv.slice(2)
const frontend = path.join(__dirname, '../../frontend')
const wallet = new Wallet(privateKey)
const requests = []

global.window = {
  ethereum: {
    async request({ method, params }) {
      if (method !== 'eth_signTypedData_v4')
        throw new Error(`unexpected ${method}`)
      const typed = JSON.parse(params[1])
      const types = { ...typed.types }
      delete types.EIP712Domain
      const signature = await wallet._signTypedData(
        typed.domain,
        types,
        typed.message
      )
      requests.push({ method, params, signature })
      return signature
    },
  },
}

async function main() {
  const { recoverKeysDydx } = require(
    path.join(frontend, 'src/scripts/keys/recovery.ts')
  )
  const { EthereumAddress } = require(
    require.resolve('@explorer/types', { paths: [frontend] })
  )
  const keys = await recoverKeysDydx(
    EthereumAddress(wallet.address),
    Number(chainId)
  )
  process.stdout.write(
    JSON.stringify({
      account: keys.account.toString(),
      starkKey: keys.starkKey.toString(),
      registration: keys.registration,
      requests,
    })
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
