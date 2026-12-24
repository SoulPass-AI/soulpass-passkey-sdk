/**
 * Per-Execute ephemeral signer PDAs, seeded `["machine_ephemeral", wallet, nonce u64 LE, index u8, bump]`, for inner
 * instructions that need an extra signer. Each derivation is good for the one Execute at that nonce.
 */

import { PublicKey } from '@solana/web3.js'
import { u64LE } from './wire-format/_bytes'
import { findProgramAddress } from './wire-format/program-address'
import { MAX_EPHEMERAL_SIGNERS } from './wire-format/constants'
import type { StatePdaKey } from './types'

export const EPHEMERAL_SIGNER_SEED_PREFIX = new TextEncoder().encode(
  'machine_ephemeral',
)

export interface EphemeralSigner {
  pubkey: PublicKey
  bump: number
  index: number
}

export interface DeriveEphemeralSignersInput {
  walletAddress: StatePdaKey
  walletNonce: bigint
  count: number
  programId: PublicKey
}

/**
 * The nonce must still be current at Execute time, else the chain rejects with `MessageMismatch`. Throws if `count`
 * is outside `1..=MAX_EPHEMERAL_SIGNERS`.
 */
export function deriveEphemeralSigners(
  input: DeriveEphemeralSignersInput,
): EphemeralSigner[] {
  const { walletAddress, walletNonce, count, programId } = input
  // Integer check first: 1.5 passes the range test and would loop twice.
  if (!Number.isInteger(count) || count < 1 || count > MAX_EPHEMERAL_SIGNERS) {
    throw new RangeError(
      `count must be in [1, ${MAX_EPHEMERAL_SIGNERS}] — got ${count}`,
    )
  }
  const walletKeyBytes = walletAddress.toBytes()
  // `u64LE` throws RangeError on an out-of-range nonce.
  const nonceBytes = u64LE(walletNonce)

  const result: EphemeralSigner[] = []
  for (let i = 0; i < count; i++) {
    const indexBytes = new Uint8Array([i])
    const { address, bump } = findProgramAddress(
      [EPHEMERAL_SIGNER_SEED_PREFIX, walletKeyBytes, nonceBytes, indexBytes],
      programId.toBytes(),
    )
    result.push({ pubkey: new PublicKey(address), bump, index: i })
  }
  return result
}
