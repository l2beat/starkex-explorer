// End-to-end test of the explorer against the local anvil testnet.
//
// Starts packages/testnet (made deterministic by testnet-hooks.cjs) and the
// built backend on a fresh Postgres database, then drives headless Chromium
// with a mock MetaMask through every user flow the testnet can produce.
// Writes report.json, pages/*.html, the app logs and, for failed scenarios,
// screenshots to the output directory.
//
// usage: node src/run.mjs [options]   (see --help)
import { execFile, spawn } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { ethers } = require('ethers')
const pg = require('pg')

const ALL_SCENARIOS = [
  'smoke',
  'connect',
  'registration',
  'forcedWithdrawal',
  'forcedTrade',
  'freeze',
  'finalSmoke',
]

const opts = parseArgs(process.argv.slice(2))
const OUT = resolve(opts.out)
const RPC_PORT = 8545 // fixed by packages/testnet/src/setupAnvil.ts
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`
const APP_URL = `http://127.0.0.1:${opts.port}`
const CONTROL_URL = `http://127.0.0.1:${opts.controlPort}`
// Any fixed instant works; the virtual clock only has to stay the same between runs.
const VIRTUAL_CLOCK_BASE = Date.UTC(2023, 10, 14)

// From packages/testnet/src/constants.ts and the backend's config/starkex/dydx-local.ts.
const KEYS = readTestnetKeys()
const PERPETUAL = '0x27fac828D6E6862901ea8471fF22552D84e155D0'
const COLLATERAL_ASSET_ID = 'USDC-6'
const LOG_STATE_TRANSITION_FACT = ethers.utils.id(
  'LogStateTransitionFact(bytes32)'
)
const SAFE_BLOCK_DISTANCE = 5
const PERPETUAL_ABI_PATH = join(REPO, 'packages/testnet/build/Perpetual.json')

const processes = []
const report = {
  startedAt: new Date().toISOString(),
  options: opts,
  environment: {},
  hooks: undefined,
  scenarios: {},
  knownIssuesHit: {},
  wallet: [],
}
const pageCaptures = {}
let knownAbi
let db // pg.Client on the e2e database
let dbName
let browser
let provider
let chainId
let interrupted

async function main() {
  installSignalHandlers()
  prepareOutputDir()
  let exitCode = 1
  try {
    await preflight()
    await createDatabase()
    await startTestnet()
    await startBackend()
    // Our own signal handler does the cleanup, in order.
    browser = await chromium.launch({
      headless: !opts.headed,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    })
    const state = {}
    for (const name of opts.scenarios) {
      if (interrupted) break
      await runScenario(name, () => SCENARIOS[name](state))
    }
    exitCode = Object.values(report.scenarios).every((s) => s.status === 'pass')
      ? 0
      : 1
  } catch (e) {
    if (!interrupted) {
      report.fatal = errorToString(e)
      log(`FATAL ${report.fatal}`)
    }
  } finally {
    await finish()
  }
  if (interrupted) return // the signal handler exits
  log(`done: ${summary()}`)
  if (exitCode !== 0)
    log(`see ${join(OUT, 'report.json')}, the *.log files and failure-*.png`)
  process.exit(exitCode)
}

// #region Scenarios

const SCENARIOS = {
  // Every main page renders (200, no console/page errors, no failed same-origin
  // requests); a few probe paths must not 5xx.
  async smoke(state) {
    return smokePass('smoke', state)
  },

  // Connect through the navbar button, then exercise accountsChanged
  // (switch to bob, disconnect, reconnect as alice).
  async connect(state) {
    const alice = await newUserContext('alice')
    const page = alice.page
    await visit(page, '/')
    const button = page.locator('#connect-with-metamask')
    expect(await button.count(), 'connect button on home page').toBe(1)
    await Promise.all([page.waitForNavigation(), button.click()])
    await page.waitForLoadState('load')
    const afterConnect = await cookieAccount(alice.context)
    expect(afterConnect, 'account cookie after connect').toBe(
      alice.wallet.address.toLowerCase()
    )
    const navbarAfterConnect = await navbarText(page)
    expect(
      navbarAfterConnect
        .toLowerCase()
        .includes(alice.wallet.address.slice(0, 6).toLowerCase()),
      'navbar shows alice'
    ).toBe(true)

    await switchAccount(alice, 'bob')
    const afterSwitch = await cookieAccount(alice.context)
    expect(afterSwitch, 'account cookie after accountsChanged(bob)').toBe(
      KEYS.bob.address.toLowerCase()
    )

    await switchAccount(alice, null)
    const afterDisconnect = await cookieAccount(alice.context)
    expect(afterDisconnect, 'account cookie after accountsChanged([])').toBe(
      undefined
    )
    expect(
      await page.locator('#connect-with-metamask').count(),
      'connect button after disconnect'
    ).toBe(1)

    alice.wallet.select('alice')
    await Promise.all([
      page.waitForNavigation(),
      page.locator('#connect-with-metamask').click(),
    ])
    await page.waitForLoadState('load')
    expect(
      await cookieAccount(alice.context),
      'account cookie after reconnect'
    ).toBe(alice.wallet.address.toLowerCase())

    const userPage = await visit(page, `/users/${KEYS.alice.starkKey}`)
    expect(userPage.status, 'alice user page status (connected)').toBe(200)
    expectCleanPage(userPage, 'alice user page (connected)')
    capturePage('connected:/users/alice', userPage)
    const actions = await page
      .locator('a[href^="/forced/new/"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    state.alice = alice
    return {
      cookies: {
        afterConnect,
        afterSwitch,
        afterDisconnect: afterDisconnect ?? null,
      },
      navbarAfterConnect,
      ownerActionLinks: actions,
    }
  },

  // dYdX key recovery is automatic, so /users/recover redirects away. The
  // frontend's recovery code runs under Node instead (derive-stark-key.cjs),
  // and its output drives the real registration UI for the unregistered
  // deployer account.
  async registration() {
    const derived = {}
    for (const name of ['alice', 'deployer'])
      derived[name] = await deriveStarkKey(name)

    const dave = await newUserContext('deployer')
    const page = dave.page
    await visit(page, '/')
    await Promise.all([
      page.waitForNavigation(),
      page.locator('#connect-with-metamask').click(),
    ])
    const recover = await visit(page, '/users/recover')
    const recoverPath = new URL(page.url()).pathname
    capturePage('registration:/users/recover', recover)

    const starkKey = derived.deployer.starkKey
    await page.evaluate(
      ({ account, starkKey, registration }) => {
        localStorage.setItem(
          'accountsMap',
          JSON.stringify({ [account]: { starkKey, registration } })
        )
        document.cookie = `starkKey=${starkKey}; path=/`
      },
      {
        account: dave.wallet.address.toLowerCase(),
        starkKey,
        registration: derived.deployer.registration,
      }
    )
    const register = await visit(page, '/users/register')
    expect(register.status, '/users/register status').toBe(200)
    expectCleanPage(register, '/users/register')
    capturePage('registration:/users/register', register)
    const button = page.locator('#register-stark-key-button')
    expect(await button.count(), 'register button').toBe(1)
    await Promise.all([page.waitForURL(`**/users/${starkKey}`), button.click()])
    await confirmAndSync()
    const userPage = await visit(page, `/users/${starkKey}`)
    expect(userPage.status, 'registered user page status').toBe(200)
    expectCleanPage(userPage, 'registered user page')
    const showsAddress = userPage.html
      .toLowerCase()
      .includes(dave.wallet.address.toLowerCase())
    expect(showsAddress, 'user page shows registered eth address').toBe(true)
    capturePage('registration:/users/<derived>', userPage)
    await dave.context.close()
    return {
      recoverRedirectedTo: recoverPath,
      derivedStarkKeys: { alice: derived.alice.starkKey, deployer: starkKey },
      showsAddress,
    }
  },

  // Forced withdrawal of collateral through the UI form, followed through
  // SENT -> MINED -> INCLUDED, then the regular withdrawal it unlocks.
  async forcedWithdrawal(state) {
    const alice = (state.alice ??= await connectedUser('alice'))
    const page = alice.page
    await visit(page, `/users/${KEYS.alice.starkKey}`)
    const href = await page
      .locator(`a[href^="/forced/new/"][href$="/${COLLATERAL_ASSET_ID}"]`)
      .first()
      .getAttribute('href')
      .catch(() => null)
    expect(!!href, 'collateral withdraw link on alice user page').toBe(true)
    if (await page.locator(`a[href="${href}"][disabled]`).count()) {
      throw new Error(
        'withdraw button disabled: alice has non-positive collateral with this --seed'
      )
    }
    const positionId = href.split('/')[3]

    const form = await visit(page, href)
    expect(form.status, 'forced withdrawal form status').toBe(200)
    expectCleanPage(form, 'forced withdrawal form')
    capturePage('forcedWithdrawal:form', form)
    await page.locator('#fi-amount-input').fill('1') // USDC
    await page.waitForFunction(
      () =>
        !document.querySelector('#fi-submit-button')?.hasAttribute('disabled')
    )
    const before = report.wallet.length
    await Promise.all([
      page.waitForURL(/\/transactions\/0x[0-9a-f]{64}$/i, { timeout: 30_000 }),
      page.locator('#fi-submit-button').click(),
    ])
    const txHash = new URL(page.url()).pathname.split('/')[2]
    const sent = report.wallet
      .slice(before)
      .find((c) => c.method === 'eth_sendTransaction')
    expect(sent?.decoded?.name, 'sent function').toBe('forcedWithdrawalRequest')
    expect(sent.decoded.args.quantizedAmount, 'sent quantized amount').toBe(
      ethers.utils.parseUnits('1', 6).toString()
    )
    const receipt = await provider.getTransactionReceipt(txHash)
    expect(receipt?.status, 'forced withdrawal receipt status').toBe(1)

    const statuses = {}
    await confirmAndSync()
    statuses.afterMined = await waitForTxStatus(page, txHash, 'MINED')
    await waitForQueued(/Withdrawal queued/, 'forced withdrawal')
    // The testnet allows the withdrawal in the same tick that includes it.
    await tickAndSync()
    statuses.afterStateUpdate = await waitForTxStatus(page, txHash, 'INCLUDED')
    capturePage(
      'forcedWithdrawal:tx',
      await visit(page, `/transactions/${txHash}`)
    )

    const withUnlocked = await visit(page, `/users/${KEYS.alice.starkKey}`)
    capturePage('forcedWithdrawal:user-withdrawable', withUnlocked)
    const button = page.locator('#regular-withdrawal-form button')
    expect(await button.count(), '"Withdraw now" button').toBeGreaterThan(0)
    const before2 = report.wallet.length
    await Promise.all([
      page.waitForURL(/\/transactions\/0x[0-9a-f]{64}$/i, { timeout: 30_000 }),
      button.first().click(),
    ])
    const withdrawHash = new URL(page.url()).pathname.split('/')[2]
    const withdrawTx = report.wallet
      .slice(before2)
      .find((c) => c.method === 'eth_sendTransaction')
    expect(withdrawTx?.decoded?.name, 'withdraw function').toBe('withdraw')
    expect(
      (await provider.getTransactionReceipt(withdrawHash))?.status,
      'withdraw receipt status'
    ).toBe(1)
    await confirmAndSync()
    const withdraw = {
      afterMined: await waitForTxStatus(page, withdrawHash, 'MINED'),
    }
    capturePage(
      'forcedWithdrawal:withdraw-tx',
      await visit(page, `/transactions/${withdrawHash}`)
    )
    const after = await visit(page, `/users/${KEYS.alice.starkKey}`)
    withdraw.withdrawButtonsAfter = await page
      .locator('#regular-withdrawal-form button')
      .count()
    expect(
      withdraw.withdrawButtonsAfter,
      '"Withdraw now" buttons after withdrawing'
    ).toBe(0)
    capturePage('forcedWithdrawal:user-after-withdraw', after)
    return { positionId, txHash, statuses, withdraw }
  },

  // Forced trade: alice offers to close part of a synthetic position, bob
  // accepts, alice submits the forcedTradeRequest; then it gets included.
  async forcedTrade(state) {
    const alice = (state.alice ??= await connectedUser('alice'))
    const page = alice.page
    await visit(page, `/users/${KEYS.alice.starkKey}`)
    const hrefs = await page
      .locator('a[href^="/forced/new/"]')
      .evaluateAll((as) =>
        as
          .filter((a) => !a.hasAttribute('disabled'))
          .map((a) => a.getAttribute('href'))
      )
    const href = hrefs.find((h) => !h.endsWith(`/${COLLATERAL_ASSET_ID}`))
    expect(!!href, 'synthetic asset trade link on alice user page').toBe(true)
    const form = await visit(page, href)
    expect(form.status, 'forced trade form status').toBe(200)
    expectCleanPage(form, 'forced trade form')
    capturePage('forcedTrade:form', form)
    const props = JSON.parse(
      await page.locator('#fi-form').getAttribute('data-props')
    )
    const decimals = Number(props.asset.hashOrId.split('-').pop())
    const balance = BigInt(props.asset.balance)
    const abs = balance < 0n ? -balance : balance
    const amount = abs / 10n > 0n ? abs / 10n : abs
    const price = BigInt(props.asset.priceUSDCents)
    await page
      .locator('#fi-amount-input')
      .fill(ethers.utils.formatUnits(amount, decimals))
    await page
      .locator('#fi-price-input')
      .fill(ethers.utils.formatUnits(price, 2))
    await page.waitForFunction(
      () =>
        !document.querySelector('#fi-submit-button')?.hasAttribute('disabled'),
      null,
      { timeout: 10_000 }
    )
    await Promise.all([
      page.waitForURL(/\/offers\/\d+$/, { timeout: 30_000 }),
      page.locator('#fi-submit-button').click(),
    ])
    const offerId = new URL(page.url()).pathname.split('/')[2]
    capturePage(
      'forcedTrade:offer-created',
      await visit(page, `/offers/${offerId}`)
    )

    const bob = await connectedUser('bob')
    capturePage(
      'forcedTrade:offer-as-bob',
      await visit(bob.page, `/offers/${offerId}`)
    )
    const accept = bob.page.locator('form.accept-offer-form button')
    expect(await accept.count(), 'accept button for bob').toBe(1)
    await Promise.all([bob.page.waitForNavigation(), accept.click()])
    await bob.context.close()

    capturePage(
      'forcedTrade:offer-accepted',
      await visit(page, `/offers/${offerId}`)
    )
    const finalize = page.locator('form.finalize-offer-form button')
    expect(await finalize.count(), 'finalize button for alice').toBe(1)
    await Promise.all([
      page.waitForURL(/\/transactions\/0x[0-9a-f]{64}$/i, { timeout: 30_000 }),
      finalize.click(),
    ])
    const txHash = new URL(page.url()).pathname.split('/')[2]
    expect(
      (await provider.getTransactionReceipt(txHash))?.status,
      'forced trade receipt status'
    ).toBe(1)
    const statuses = {}
    await confirmAndSync()
    statuses.afterMined = await waitForTxStatus(page, txHash, 'MINED')
    await waitForQueued(/Trade queued/, 'forced trade')
    await tickAndSync()
    statuses.afterStateUpdate = await waitForTxStatus(page, txHash, 'INCLUDED')
    capturePage('forcedTrade:tx', await visit(page, `/transactions/${txHash}`))
    return {
      offerId,
      asset: props.asset.hashOrId,
      amount: amount.toString(),
      txHash,
      statuses,
    }
  },

  // A forced withdrawal the operator ignores past FREEZE_GRACE_PERIOD makes
  // the exchange freezable; alice freezes it via the UI and opens the escape
  // hatch, sending verifyEscape with the Merkle proof.
  async freeze(state) {
    const charliePosition = await positionIdOf(KEYS.charlie.starkKey)
    const charlie = new ethers.Wallet(KEYS.charlie.pk, provider)
    const perpetual = new ethers.Contract(PERPETUAL, knownAbi, charlie)
    await (
      await perpetual.forcedWithdrawalRequest(
        KEYS.charlie.starkKey,
        charliePosition,
        1,
        false
      )
    ).wait()
    await confirmAndSync()
    const statusBefore = await kv('freezeStatus')
    // No tick follows, so the request is never included.
    await rpc('evm_increaseTime', [15 * 24 * 60 * 60])
    await confirmAndSync()
    await waitFor(
      async () =>
        (await kv('freezeStatus')) === 'freezable' ? true : undefined,
      {
        timeout: 60_000,
        what: 'freezeStatus=freezable',
      }
    )

    const alice = (state.alice ??= await connectedUser('alice'))
    const page = alice.page
    capturePage('freeze:home-freezable', await visit(page, '/'))
    expect(
      await page.locator('a[href="/freeze"]').count(),
      'freeze banner link'
    ).toBeGreaterThan(0)
    const freezePage = await visit(page, '/freeze')
    expect(freezePage.status, '/freeze status').toBe(200)
    expectCleanPage(freezePage, '/freeze')
    capturePage('freeze:/freeze', freezePage)
    await Promise.all([
      page.waitForURL(/\/transactions\/0x[0-9a-f]{64}$/i, { timeout: 30_000 }),
      page.locator('#freeze-request-form button').click(),
    ])
    const freezeHash = new URL(page.url()).pathname.split('/')[2]
    await confirmAndSync()
    await waitFor(
      async () => ((await kv('freezeStatus')) === 'frozen' ? true : undefined),
      { timeout: 60_000, what: 'freezeStatus=frozen' }
    )
    capturePage(
      'freeze:freeze-tx',
      await visit(page, `/transactions/${freezeHash}`)
    )

    capturePage(
      'freeze:user-frozen',
      await visit(page, `/users/${KEYS.alice.starkKey}`)
    )
    const escapeHref = await page
      .locator('a[href^="/escape/"]')
      .first()
      .getAttribute('href')
      .catch(() => null)
    expect(!!escapeHref, 'escape link on frozen user page').toBe(true)
    const escapePage = await visit(page, escapeHref)
    expect(escapePage.status, 'escape page status').toBe(200)
    expectCleanPage(escapePage, 'escape page')
    capturePage('freeze:escape', escapePage)
    const beforeWallet = report.wallet.length
    await Promise.all([
      page.waitForURL(/\/transactions\/0x[0-9a-f]{64}$/i, { timeout: 30_000 }),
      page.locator('#verify-escape-request-form button').click(),
    ])
    const verify = report.wallet
      .slice(beforeWallet)
      .find((c) => c.method === 'eth_sendTransaction')
    expect(verify?.decoded?.name, 'escape verify function').toBe('verifyEscape')
    const verifyHash = new URL(page.url()).pathname.split('/')[2]
    capturePage(
      'freeze:verify-escape-tx',
      await visit(page, `/transactions/${verifyHash}`)
    )
    return {
      statusBefore,
      escapeHref,
      freezeTx: freezeHash,
      verifyEscapeTo: verify.to,
    }
  },

  // Re-run the smoke checks once the chain has forced transactions in it.
  async finalSmoke(state) {
    return smokePass('finalSmoke', state)
  },
}

async function smokePass(name, state) {
  const ctx = (state.anon ??= await newUserContext('alice'))
  const page = ctx.page
  const pages = [
    '/',
    '/state-updates',
    '/forced-transactions',
    '/offers',
    '/tutorials',
    '/metamask-required',
  ]
  for (const { id } of await dbRows(
    'select id from state_updates order by id'
  )) {
    pages.push(
      `/state-updates/${id}`,
      `/state-updates/${id}/balance-changes`,
      `/state-updates/${id}/transactions`
    )
  }
  for (const who of ['alice', 'bob']) {
    const sk = KEYS[who].starkKey
    pages.push(
      `/users/${sk}`,
      `/users/${sk}/assets`,
      `/users/${sk}/balance-changes`,
      `/users/${sk}/transactions`,
      `/users/${sk}/offers`
    )
  }
  const alicePosition = await positionIdOf(KEYS.alice.starkKey)
  pages.push(`/proof/${alicePosition}`)
  pages.push(
    `/search?query=${KEYS.alice.starkKey}`,
    `/search?query=${KEYS.alice.address}`
  )

  const tutorialsPage = await visit(page, '/tutorials')
  const tutorialLinks = await page
    .locator('a[href^="/tutorials/"]')
    .evaluateAll((as) => [
      ...new Set(as.map((a) => a.getAttribute('href').split('#')[0])),
    ])
  pages.push(...tutorialLinks)
  for (const { id } of await dbRows(
    'select id from forced_trade_offers order by id'
  ))
    pages.push(`/offers/${id}`)
  for (const { transaction_hash } of await dbRows(
    'select transaction_hash from user_transactions order by id'
  )) {
    pages.push(`/transactions/${transaction_hash}`)
  }

  // Missing or not-applicable resources: any 4xx is fine, a 5xx is a bug.
  const probes = [
    '/does-not-exist',
    '/state-updates/999999',
    '/offers/999999',
    `/transactions/0x${'00'.repeat(32)}`,
    `/users/0x${'0'.repeat(63)}1`,
    '/tutorials/does-not-exist',
    '/users/register',
    '/users/recover',
    '/freeze',
    `/forced/new/${alicePosition}/${COLLATERAL_ASSET_ID}`,
    `/escape/${alicePosition}`,
    '/search?query=nonsense',
    '/search?query=1',
  ]

  const failures = []
  const knownIssuesHit = []
  const uniquePages = [...new Set(pages)]
  for (const path of uniquePages) {
    const r = path === '/tutorials' ? tutorialsPage : await visit(page, path)
    capturePage(`${name}:${path}`, r)
    const problems = pageProblems(r)
    if (r.status === 200 && !problems.length) continue
    const known = KNOWN_ISSUES.find((issue) => issue.matches(path, r))
    if (known) {
      knownIssuesHit.push({ path, status: r.status, issue: known.id })
      report.knownIssuesHit[known.id] = known.description
      continue
    }
    if (r.status !== 200) failures.push(`${path}: status ${r.status}`)
    if (problems.length) failures.push(`${path}: ${problems.join('; ')}`)
  }
  for (const path of probes) {
    const r = await visit(page, path, { expectError: true })
    capturePage(`${name}:probe:${path}`, r)
    if (r.status >= 500) failures.push(`${path}: status ${r.status}`)
    if (r.pageErrors.length)
      failures.push(`${path}: page errors ${r.pageErrors.join(' | ')}`)
  }
  if (failures.length)
    throw new Error(`smoke failures:\n  ${failures.join('\n  ')}`)
  return { pageCount: uniquePages.length + probes.length, knownIssuesHit }
}

// Real app bugs the e2e reaches. A smoke page failing only because of one of
// these is listed under knownIssuesHit instead of failing the run; once the
// bug is fixed, delete its entry here.
const KNOWN_ISSUES = [
  {
    id: 'forced-trade-counterparty-user-page-500',
    description:
      'UserTransactionRepository.getByStarkKey builds `type IN (...) AND stark_key_a = X OR stark_key_b = X` ' +
      '(no grouping), so for the counterparty of a forced trade getPerpetualEscapables receives the ForcedTrade ' +
      'row as a VerifyEscape and crashes on data.positionId: /users/<starkKeyB> and /users/<starkKeyB>/assets return 500.',
    // Bob only becomes a counterparty in the forcedTrade scenario.
    matches: (path, r) =>
      report.scenarios.forcedTrade?.status === 'pass' &&
      r.status === 500 &&
      new RegExp(`^/users/${KEYS.bob.starkKey}(/assets)?$`).test(path),
  },
]

// #endregion
// #region Browser and wallet mock

// Injected before any page script. Requests go to Node through an exposed
// binding; Node holds the private keys and talks to the chain.
const WALLET_INIT_SCRIPT = `(() => {
  const listeners = {}
  const ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      const res = await window.__e2eWalletRequest({ method, params: params ?? [] })
      if (res.error) {
        const error = new Error(res.error.message)
        error.code = res.error.code
        throw error
      }
      return res.result
    },
    on(event, fn) { (listeners[event] ||= []).push(fn); return ethereum },
    removeListener(event, fn) { listeners[event] = (listeners[event] || []).filter((f) => f !== fn); return ethereum },
    __e2eEmit(event, data) { for (const fn of listeners[event] || []) fn(data) },
  }
  window.ethereum = ethereum
})()`

class MockWallet {
  constructor(name) {
    this.connected = false
    this.select(name)
  }

  select(name) {
    this.account = name
    this.signer = new ethers.Wallet(KEYS[name].pk, provider)
    this.address = this.signer.address
  }

  async handle({ method, params }) {
    try {
      return { result: await this.dispatch(method, params) }
    } catch (e) {
      return { error: { code: e.code ?? -32603, message: e.message } }
    }
  }

  async dispatch(method, params) {
    const lower = this.address.toLowerCase()
    switch (method) {
      case 'eth_requestAccounts':
        this.connected = true
        return this.record(method, params, [lower])
      case 'eth_accounts':
        return this.connected ? [lower] : []
      case 'eth_chainId':
        return ethers.utils.hexValue(chainId)
      case 'net_version':
        return String(chainId)
      case 'wallet_switchEthereumChain':
      case 'wallet_addEthereumChain':
        return this.record(method, params, null)
      case 'personal_sign': {
        // MetaMask accepts both [data, address] and the legacy [address, data].
        let [data, address] = params
        if (ethers.utils.isAddress(data) && !ethers.utils.isAddress(address))
          [data, address] = [address, data]
        this.assertAccount(address)
        const message = ethers.utils.isHexString(data)
          ? ethers.utils.arrayify(data)
          : data
        return this.record(
          method,
          params,
          await this.signer.signMessage(message)
        )
      }
      case 'eth_sign': {
        const [address, digest] = params
        this.assertAccount(address)
        return this.record(
          method,
          params,
          ethers.utils.joinSignature(
            this.signer._signingKey().signDigest(digest)
          )
        )
      }
      case 'eth_signTypedData_v4': {
        const [address, json] = params
        this.assertAccount(address)
        const typed = typeof json === 'string' ? JSON.parse(json) : json
        const types = { ...typed.types }
        delete types.EIP712Domain
        return this.record(
          method,
          params,
          await this.signer._signTypedData(typed.domain, types, typed.message)
        )
      }
      case 'eth_sendTransaction': {
        const [tx] = params
        this.assertAccount(tx.from)
        const response = await this.signer.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ?? 0,
          ...(tx.gas ? { gasLimit: tx.gas } : {}),
        })
        await response.wait()
        return this.record(method, params, response.hash, {
          to: tx.to,
          decoded: decodeCall(tx.data),
        })
      }
      default:
        return provider.send(method, params)
    }
  }

  assertAccount(address) {
    if (!address || address.toLowerCase() !== this.address.toLowerCase()) {
      const e = new Error(`wallet ${this.account} asked to act for ${address}`)
      e.code = 4100
      throw e
    }
  }

  record(method, params, result, extra = {}) {
    report.wallet.push({
      seq: report.wallet.length,
      wallet: this.account,
      method,
      params,
      result,
      ...extra,
    })
    return result
  }
}

async function newUserContext(name, { connect = false } = {}) {
  const context = await browser.newContext({ baseURL: APP_URL })
  const wallet = new MockWallet(name)
  await context.exposeBinding('__e2eWalletRequest', (_source, request) =>
    wallet.handle(request)
  )
  await context.addInitScript(WALLET_INIT_SCRIPT)
  await blankOutsideImages(context)
  const page = await context.newPage()
  instrumentPage(page)
  if (connect) {
    await visit(page, '/')
    await Promise.all([
      page.waitForNavigation(),
      page.locator('#connect-with-metamask').click(),
    ])
    await page.waitForLoadState('load')
    const account = await cookieAccount(context)
    if (account !== wallet.address.toLowerCase())
      throw new Error(`connect as ${name} failed (cookie ${account})`)
  }
  return { name, context, page, wallet }
}

// Asset icons come from dydx.trade and some images from Contentful. Serving a
// blank image instead keeps a third-party outage from failing the run.
async function blankOutsideImages(context) {
  const appOrigin = new URL(APP_URL).origin
  await context.route(
    (url) => url.origin !== appOrigin,
    (route) =>
      route.request().resourceType() === 'image'
        ? route.fulfill({ contentType: 'image/gif', body: BLANK_GIF })
        : route.continue()
  )
}

const BLANK_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
)

function connectedUser(name) {
  return newUserContext(name, { connect: true })
}

async function switchAccount(user, name) {
  if (name) {
    user.wallet.select(name)
    user.wallet.connected = true
  } else {
    user.wallet.connected = false
  }
  const accounts = name ? [user.wallet.address.toLowerCase()] : []
  await Promise.all([
    user.page.waitForNavigation(),
    user.page.evaluate(
      (accounts) => window.ethereum.__e2eEmit('accountsChanged', accounts),
      accounts
    ),
  ])
  await user.page.waitForLoadState('load')
}

async function cookieAccount(context) {
  return (await context.cookies()).find((c) => c.name === 'account')?.value
}

async function navbarText(page) {
  return (
    await page
      .locator('nav')
      .first()
      .innerText()
      .catch(() => '')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function instrumentPage(page) {
  page.__e2e = { console: [], pageErrors: [], failed: [] }
  const origin = new URL(APP_URL).origin
  page.on('console', (msg) => {
    if (msg.type() === 'error') page.__e2e.console.push(msg.text())
  })
  page.on('pageerror', (e) =>
    page.__e2e.pageErrors.push(String(e?.message ?? e))
  )
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(origin))
      page.__e2e.failed.push(
        `${req.method()} ${pathOf(req.url())} ${req.failure()?.errorText}`
      )
  })
  page.on('response', (res) => {
    const req = res.request()
    if (
      res.url().startsWith(origin) &&
      res.status() >= 400 &&
      req.resourceType() !== 'document'
    ) {
      page.__e2e.failed.push(
        `${req.method()} ${pathOf(res.url())} ${res.status()}`
      )
    }
  })
}

async function visit(page, path, { expectError = false } = {}) {
  page.__e2e.console.length = 0
  page.__e2e.pageErrors.length = 0
  page.__e2e.failed.length = 0
  const response = await page.goto(path, { waitUntil: 'load' })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  const status = response?.status()
  const html = await documentHtml(page, response)
  // The browser logs the document's own error status; expected for probes.
  const documentErrorStatus = status >= 400 ? `status of ${status}` : null
  return {
    path,
    finalPath: pathOf(page.url()),
    status,
    html,
    consoleErrors: page.__e2e.console.filter(
      (t) =>
        !(documentErrorStatus && expectError && t.includes(documentErrorStatus))
    ),
    pageErrors: [...page.__e2e.pageErrors],
    failedRequests: [...page.__e2e.failed],
  }
}

// The served HTML, or the live DOM when the response body is gone (redirects).
async function documentHtml(page, response) {
  try {
    return (await response?.text()) ?? ''
  } catch {
    return page.content()
  }
}

function pageProblems(r) {
  const problems = []
  if (r.consoleErrors.length)
    problems.push(`console errors: ${r.consoleErrors.join(' | ')}`)
  if (r.pageErrors.length)
    problems.push(`page errors: ${r.pageErrors.join(' | ')}`)
  if (r.failedRequests.length)
    problems.push(`failed requests: ${r.failedRequests.join(' | ')}`)
  return problems
}

function expectCleanPage(r, what) {
  const problems = pageProblems(r)
  if (problems.length) throw new Error(`${what}: ${problems.join('; ')}`)
}

function capturePage(key, r) {
  pageCaptures[key] = r
}

const TX_STATUSES =
  /\b(SENT|MINED|INCLUDED|REVERTED|CREATED|ACCEPTED|CANCELLED|EXPIRED)\b(?: \(\d\/\d\))?/g

async function waitForTxStatus(page, txHash, wanted) {
  return waitFor(
    async () => {
      const r = await visit(page, `/transactions/${txHash}`)
      if (r.status !== 200) return undefined
      const text = await page.locator('main, body').first().innerText()
      const statuses = [...text.matchAll(TX_STATUSES)].map((m) => m[0])
      return statuses[0]?.startsWith(wanted) ? statuses : undefined
    },
    { timeout: 60_000, interval: 2_000, what: `tx page to show ${wanted}` }
  )
}

// #endregion
// #region Stack lifecycle

async function preflight() {
  report.environment = {
    node: process.version,
    anvil: await commandOutput('anvil', ['--version']).catch(() => {
      throw new Error(
        'anvil not found on PATH; install Foundry (https://getfoundry.sh)'
      )
    }),
    repoHead: await commandOutput('git', [
      '-C',
      REPO,
      'rev-parse',
      'HEAD',
    ]).catch(() => 'unknown'),
  }
  for (const [what, port] of [
    ['rpc', RPC_PORT],
    ['backend', opts.port],
    ['testnet control', opts.controlPort],
  ]) {
    if (!(await portFree(port)))
      throw new Error(
        `port ${port} (${what}) is busy; is another e2e run, testnet or anvil still running?`
      )
  }
  for (const [path, build] of [
    ['packages/backend/build', 'pnpm build'],
    ['packages/frontend/build', 'pnpm build'],
    [PERPETUAL_ABI_PATH, 'pnpm build'],
  ]) {
    if (!existsSync(resolve(REPO, path)))
      throw new Error(`${path} is missing; run \`${build}\` first`)
  }
  knownAbi = new ethers.utils.Interface([
    ...JSON.parse(readFileSync(PERPETUAL_ABI_PATH, 'utf8')).abi.filter(
      (f) => f.type === 'function'
    ),
    // Sent to the escape verifier, which the testnet does not deploy.
    'function verifyEscape(uint256[] merkleProof, uint256 nAssets, uint256[] sharedState)',
  ])
}

async function createDatabase() {
  dbName = `e2e_${Date.now()}_${process.pid}`
  const admin = new pg.Client({ connectionString: `${opts.pg}/postgres` })
  await admin.connect()
  await admin.query(`CREATE DATABASE ${dbName}`)
  await admin.end()
  db = new pg.Client({ connectionString: `${opts.pg}/${dbName}` })
  await db.connect()
  log(`database ${dbName}`)
}

async function dropDatabase() {
  if (!dbName || opts.keepDb) return
  await db?.end().catch(() => {})
  const admin = new pg.Client({ connectionString: `${opts.pg}/postgres` })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
  await admin.end()
  log(`dropped ${dbName}`)
}

async function startTestnet() {
  const env = {
    ...process.env,
    E2E_SEED: String(opts.seed),
    E2E_VIRTUAL_CLOCK_BASE: String(VIRTUAL_CLOCK_BASE),
    E2E_CONTROL_PORT: String(opts.controlPort),
  }
  // The testnet's `dev` script, plus the hooks.
  const args = [
    '--require',
    join(HERE, 'testnet-hooks.cjs'),
    '-r',
    'esbuild-register',
    'src/index.ts',
  ]
  const testnet = startProcess('testnet', process.execPath, args, {
    cwd: join(REPO, 'packages/testnet'),
    env,
  })
  chainId = await waitFor(
    async () => {
      if (testnet.exited)
        throw new Error(
          `testnet exited early (code ${testnet.exitCode}); see testnet.log`
        )
      return (
        Number(await rpc('eth_chainId', []).catch(() => undefined)) || undefined
      )
    },
    { timeout: 120_000, what: 'testnet RPC' }
  )
  provider = new ethers.providers.StaticJsonRpcProvider(RPC_URL, chainId)
  report.environment.chainId = chainId
  await waitFor(
    async () => {
      if (testnet.exited)
        throw new Error(
          `testnet exited early (code ${testnet.exitCode}); see testnet.log`
        )
      return (await countStateTransitions()) >= 3 ? true : undefined
    },
    { timeout: 180_000, what: 'initial 3 state transitions' }
  )
  // The testnet starts its tick interval just after the third update is mined.
  report.hooks = await waitFor(
    async () => {
      const status = await fetchJson(`${CONTROL_URL}/status`)
      return status.tickControl ? status : undefined
    },
    { timeout: 10_000, what: 'the testnet tick interval' }
  ).catch(() => fetchJson(`${CONTROL_URL}/status`))
  assertHooksEngaged(report.hooks)
  log(`testnet ready: chain ${chainId}, hooks ${JSON.stringify(report.hooks)}`)
}

// A hook that did not engage makes the run random or wall-clock bound.
function assertHooksEngaged(hooks) {
  const missing = []
  if (!hooks.seeded) missing.push('Math.random is not seeded')
  if (!hooks.virtualClockHits)
    missing.push(
      'the virtual clock was never read (no Simulation/StateUpdater frame seen)'
    )
  if (!hooks.tickControl)
    missing.push('the 60s simulation interval was not captured')
  if (missing.length)
    throw new Error(
      `testnet hooks did not engage: ${missing.join('; ')}. Did packages/testnet change? See testnet-hooks.cjs`
    )
}

async function startBackend() {
  await mineBlocks(SAFE_BLOCK_DISTANCE + 1)
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    DEPLOYMENT_ENV: 'local',
    STARKEX_INSTANCE: 'dydx-local',
    LOCAL_DB_URL: `${opts.pg}/${dbName}`,
    PORT: String(opts.port),
    LOG_FORMAT: 'json',
    LOG_LEVEL: 'INFO',
  }
  // The root `start` script.
  const args = ['--enable-source-maps', 'build']
  const backend = startProcess('backend', process.execPath, args, {
    cwd: join(REPO, 'packages/backend'),
    env,
  })
  await waitFor(
    async () => {
      if (backend.exited)
        throw new Error(
          `backend exited early (code ${backend.exitCode}); see backend.log`
        )
      const res = await fetch(`${APP_URL}/status`).catch(() => undefined)
      return res?.ok ? true : undefined
    },
    { timeout: 120_000, what: 'backend HTTP' }
  )
  await waitForSync()
  const count = Number(
    (await dbRows('select count(*)::int as n from state_updates'))[0].n
  )
  if (count < 3) throw new Error(`backend synced only ${count} state updates`)
  log(`backend synced ${count} state updates`)
}

// Each process gets its own process group, so stopping it also stops its
// children (anvil under the testnet).
function startProcess(name, command, args, { cwd, env }) {
  const logFile = createWriteStream(join(OUT, `${name}.log`))
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const proc = {
    name,
    child,
    output: '',
    exited: false,
    exitCode: undefined,
    seen: {},
  }
  const onData = (chunk) => {
    logFile.write(chunk)
    proc.output += chunk.toString()
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  child.on('exit', (code, signal) => {
    proc.exited = true
    proc.exitCode = code ?? signal
    logFile.end()
  })
  processes.push(proc)
  log(`started ${name} (pgid ${child.pid})`)
  return proc
}

async function stopProcess(proc) {
  const pgid = proc.child.pid
  const alive = () => {
    try {
      process.kill(-pgid, 0)
      return true
    } catch {
      return false
    }
  }
  if (!alive()) return
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {}
  for (let i = 0; i < 50 && alive(); i++) await sleep(100)
  if (alive()) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {}
  }
  log(`stopped ${proc.name}`)
}

// Outputs are written before teardown. Safe to call twice.
let finishPromise
function finish() {
  finishPromise ??= (async () => {
    try {
      writeOutputs()
    } catch (e) {
      log(`writing outputs failed: ${errorToString(e)}`)
    }
    await cleanup()
  })()
  return finishPromise
}

let cleanupPromise
function cleanup() {
  cleanupPromise ??= (async () => {
    await browser?.close().catch(() => {})
    for (const proc of [...processes].reverse())
      await stopProcess(proc).catch(() => {})
    await dropDatabase().catch((e) => log(`drop database failed: ${e.message}`))
  })()
  return cleanupPromise
}

function installSignalHandlers() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, async () => {
      if (interrupted) return
      interrupted = signal
      log(`${signal}: writing outputs and cleaning up`)
      report.fatal = `interrupted by ${signal}`
      // Kill the stack even if finishing hangs.
      const hardStop = setTimeout(
        () => cleanup().then(() => process.exit(130)),
        30_000
      )
      await finish()
      clearTimeout(hardStop)
      process.exit(130)
    })
  }
}

// #endregion
// #region Chain and backend helpers

async function rpc(method, params) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = await res.json()
  if (body.error) throw new Error(`${method}: ${body.error.message}`)
  return body.result
}

async function mineBlocks(n) {
  for (let i = 0; i < n; i++) await rpc('evm_mine', [])
}

async function countStateTransitions() {
  const logs = await rpc('eth_getLogs', [
    {
      address: PERPETUAL,
      fromBlock: '0x0',
      toBlock: 'latest',
      topics: [LOG_STATE_TRANSITION_FACT],
    },
  ])
  return logs.length
}

// Pushes everything up to the current head past the backend's
// safeBlockDistance, then waits until the backend processed it.
async function confirmAndSync() {
  await mineBlocks(SAFE_BLOCK_DISTANCE + 1)
  await waitForSync()
}

async function waitForSync() {
  const target = (await provider.getBlockNumber()) - SAFE_BLOCK_DISTANCE - 1
  await waitFor(
    async () => {
      const synced = Number((await kv('lastBlockNumberSynced')) ?? -1)
      if (synced < target) return undefined
      const [row] = await dbRows(
        `select (select coalesce(max(id), 0) from state_updates) as su,
                (select coalesce(max(state_update_id), 0) from preprocessed_state_updates) as pre`
      )
      return Number(row.su) === Number(row.pre) ? true : undefined
    },
    { timeout: 120_000, interval: 500, what: `backend sync to block ${target}` }
  )
  await sleep(500)
}

async function tickAndSync() {
  const before = await countStateTransitions()
  const res = await fetch(`${CONTROL_URL}/tick`, { method: 'POST' })
  if (!res.ok) throw new Error(`tick failed: ${res.status} ${await res.text()}`)
  await waitFor(
    async () => ((await countStateTransitions()) > before ? true : undefined),
    {
      timeout: 60_000,
      what: 'next state transition',
    }
  )
  await confirmAndSync()
}

// The testnet queues a forced action when it sees the request event; ticking
// before that would leave the action out of the next state update.
async function waitForQueued(pattern, what) {
  const testnet = processes.find((p) => p.name === 'testnet')
  const count = () =>
    (testnet.output.match(new RegExp(pattern, 'g')) ?? []).length
  const seen = testnet.seen[pattern] ?? 0
  await waitFor(() => (count() > seen ? true : undefined), {
    timeout: 30_000,
    what: `testnet to queue ${what}`,
  })
  testnet.seen[pattern] = count()
}

async function kv(key) {
  const rows = await dbRows('select value from key_values where key = $1', [
    key,
  ])
  return rows[0]?.value
}

async function dbRows(sql, params = []) {
  return (await db.query(sql, params)).rows
}

async function positionIdOf(starkKey) {
  const rows = await dbRows(
    'select position_id from positions where stark_key = $1 order by state_update_id desc limit 1',
    [starkKey]
  )
  if (!rows[0]) throw new Error(`no position for ${starkKey}`)
  return rows[0].position_id
}

async function deriveStarkKey(name) {
  const out = await commandOutput(process.execPath, [
    join(HERE, 'derive-stark-key.cjs'),
    KEYS[name].pk,
    String(chainId),
  ])
  const result = JSON.parse(out)
  for (const r of result.requests) {
    report.wallet.push({
      seq: report.wallet.length,
      wallet: name,
      method: r.method,
      params: r.params,
      result: r.signature,
      via: 'derive-stark-key.cjs',
    })
  }
  return result
}

function decodeCall(data) {
  try {
    const parsed = knownAbi.parseTransaction({ data })
    const args = {}
    parsed.functionFragment.inputs.forEach((input, i) => {
      args[input.name || `arg${i}`] = stringifyArg(parsed.args[i])
    })
    return { name: parsed.name, signature: parsed.signature, args }
  } catch {
    return { name: null, selector: data?.slice(0, 10) }
  }
}

function stringifyArg(v) {
  if (ethers.BigNumber.isBigNumber(v)) return v.toString()
  if (Array.isArray(v)) return v.map(stringifyArg)
  return v
}

// #endregion
// #region Output

// --out may point at a directory that holds other things, so only an empty
// one or one an earlier run marked as its own gets cleaned.
const OUTPUT_MARKER = '.starkex-e2e-output'

function prepareOutputDir() {
  mkdirSync(OUT, { recursive: true })
  const names = readdirSync(OUT)
  if (names.length > 0 && !names.includes(OUTPUT_MARKER)) {
    console.error(
      `--out ${OUT} is not empty and was not written by this harness; pick an empty or new directory`
    )
    process.exit(2)
  }
  const ours =
    /^(report\.json|pages|testnet\.log|backend\.log|failure-.*\.png)$/
  for (const name of names) {
    if (ours.test(name))
      rmSync(join(OUT, name), { recursive: true, force: true })
  }
  writeFileSync(join(OUT, OUTPUT_MARKER), '')
}

function writeOutputs() {
  report.finishedAt = new Date().toISOString()
  report.summary = summary()
  report.environment.backendErrorLogLines = countBackendErrors()
  writeFileSync(
    join(OUT, 'report.json'),
    JSON.stringify(report, null, 2) + '\n'
  )
  mkdirSync(join(OUT, 'pages'), { recursive: true })
  for (const [key, page] of Object.entries(pageCaptures)) {
    const file = `${key.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 150)}.html`
    writeFileSync(
      join(OUT, 'pages', file),
      `<!-- ${page.status} ${page.path} -> ${page.finalPath} -->\n${page.html}\n`
    )
  }
}

function countBackendErrors() {
  try {
    const lines = readFileSync(join(OUT, 'backend.log'), 'utf8').split('\n')
    return lines.filter(
      (l) => l.includes('"level":"ERROR"') || l.includes('"level":"CRITICAL"')
    ).length
  } catch {
    return undefined
  }
}

function summary() {
  const entries = Object.entries(report.scenarios)
  return (
    entries.map(([k, v]) => `${k}=${v.status}`).join(' ') +
    (report.fatal ? ' FATAL' : '')
  )
}

// #endregion
// #region Generic utilities

async function runScenario(name, fn) {
  const started = Date.now()
  log(`scenario ${name}: start`)
  try {
    const details = await fn()
    report.scenarios[name] = {
      status: 'pass',
      durationMs: Date.now() - started,
      details,
    }
  } catch (e) {
    report.scenarios[name] = {
      status: 'fail',
      durationMs: Date.now() - started,
      error: errorToString(e),
    }
    await screenshotAll(name)
  }
  const { status, error } = report.scenarios[name]
  log(`scenario ${name}: ${status}${error ? ` - ${error.split('\n')[0]}` : ''}`)
}

async function screenshotAll(name) {
  if (!browser) return
  let i = 0
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      await page
        .screenshot({
          path: join(OUT, `failure-${name}-${i++}.png`),
          fullPage: true,
        })
        .catch(() => {})
    }
  }
}

function expect(actual, what) {
  const fail = (msg) => {
    throw new Error(`${what}: ${msg}`)
  }
  return {
    toBe: (expected) =>
      actual === expected ||
      fail(
        `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      ),
    toBeGreaterThan: (n) =>
      actual > n || fail(`expected > ${n}, got ${actual}`),
  }
}

async function waitFor(
  fn,
  { timeout = 30_000, interval = 1_000, what = 'condition' } = {}
) {
  const deadline = Date.now() + timeout
  let lastError
  for (;;) {
    try {
      const v = await fn()
      if (v !== undefined) return v
    } catch (e) {
      if (/exited early/.test(e.message)) throw e
      lastError = e
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${timeout}ms waiting for ${what}${lastError ? ` (last error: ${lastError.message})` : ''}`
      )
    }
    await sleep(interval)
  }
}

async function fetchJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res.json()
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

async function commandOutput(cmd, args) {
  const { stdout } = await promisify(execFile)(cmd, args, {
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout.trim()
}

function readTestnetKeys() {
  const src = readFileSync(
    join(REPO, 'packages/testnet/src/constants.ts'),
    'utf8'
  )
  const keys = {}
  for (const name of ['deployer', 'alice', 'bob', 'charlie']) {
    const upper = name.toUpperCase()
    const pk = src.match(
      new RegExp(`${upper}_PK\\s*=\\s*'(0x[0-9a-fA-F]{64})'`)
    )?.[1]
    if (!pk)
      throw new Error(
        `${upper}_PK not found in packages/testnet/src/constants.ts`
      )
    const starkKey = src.match(
      new RegExp(
        `${upper}_STARK_KEY\\s*=\\s*StarkKey\\(\\s*'([0-9a-fA-F]{64})'`
      )
    )?.[1]
    keys[name] = {
      pk,
      address: new ethers.Wallet(pk).address,
      starkKey: starkKey && `0x${starkKey.toLowerCase()}`,
    }
  }
  return keys
}

function parseArgs(argv) {
  const env = process.env
  const o = {
    out: env.E2E_OUT ?? join(HERE, '../out'),
    pg: env.E2E_PG ?? 'postgresql://postgres:password@127.0.0.1:5432',
    port: Number(env.E2E_PORT ?? 3401),
    controlPort: Number(env.E2E_CONTROL_PORT ?? 8547),
    // Seed 1 leaves alice with negative collateral, which disables the forced
    // withdrawal button; seed 2 reaches every flow.
    seed: Number(env.E2E_SEED ?? 2),
    scenarios: env.E2E_SCENARIOS?.split(',') ?? ALL_SCENARIOS,
    headed: false,
    keepDb: false,
  }
  const flags = {
    '--out': (v) => (o.out = v),
    '--pg': (v) => (o.pg = v),
    '--port': (v) => (o.port = Number(v)),
    '--control-port': (v) => (o.controlPort = Number(v)),
    '--seed': (v) => (o.seed = Number(v)),
    '--scenarios': (v) => (o.scenarios = v.split(',')),
  }
  const switches = {
    '--headed': () => (o.headed = true),
    '--keep-db': () => (o.keepDb = true),
    '--help': () => {
      console.log(help())
      process.exit(0)
    },
  }
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s)
    if (switches[flag]) switches[flag]()
    else if (flags[flag]) flags[flag](inline ?? argv[++i])
    else {
      console.error(`unknown argument ${argv[i]}\n\n${help()}`)
      process.exit(2)
    }
  }
  const unknown = o.scenarios.filter((s) => !ALL_SCENARIOS.includes(s))
  if (unknown.length) {
    console.error(
      `unknown scenarios: ${unknown.join(', ')} (known: ${ALL_SCENARIOS.join(', ')})`
    )
    process.exit(2)
  }
  return o
}

function help() {
  return `usage: pnpm test:e2e [options]   (or node src/run.mjs in packages/e2e)

Needs a built repo (pnpm build), anvil on PATH, Playwright's Chromium, and a
Postgres server.

  --out <dir>          new, empty, or earlier e2e output dir: report.json, pages/, *.log,
                       failure-*.png (default packages/e2e/out)
  --pg <url>           Postgres server URL without database name (default postgresql://postgres:password@127.0.0.1:5432)
  --port <n>           backend port (default 3401); the testnet RPC is always 8545
  --control-port <n>   testnet hook control port (default 8547)
  --seed <n>           simulation PRNG seed (default 2)
  --scenarios <a,b>    subset of ${ALL_SCENARIOS.join(',')}
  --keep-db            do not drop the database
  --headed             show the browser
Environment: E2E_OUT, E2E_PG, E2E_PORT, E2E_CONTROL_PORT, E2E_SEED, E2E_SCENARIOS.`
}

function pathOf(url) {
  const u = new URL(url)
  return u.pathname + u.search
}

function errorToString(e) {
  return e?.stack ?? String(e)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function log(msg) {
  console.log(`[e2e ${new Date().toISOString().slice(11, 19)}] ${msg}`)
}

// #endregion

main()
