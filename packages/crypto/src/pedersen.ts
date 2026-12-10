import { PedersenHash } from '@explorer/types'
import { pool as createPool } from 'workerpool'

// A relative path, because pnpm does not link a package into its own
// node_modules, so `@explorer/crypto/...` does not resolve from here.
const pool = createPool(require.resolve('../worker/worker.js'))

export async function pedersen(
  a: PedersenHash,
  b: PedersenHash
): Promise<PedersenHash> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  return PedersenHash(await pool.exec('pedersenSync', [a, b]))
}

export function terminateWorkerPool() {
  return pool.terminate()
}
