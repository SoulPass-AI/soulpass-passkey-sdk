import { describe, it, expect, vi } from 'vitest'
import { Keypair, PublicKey as Key } from '@solana/web3.js'
import type { AccountInfo, Connection, PublicKey } from '@solana/web3.js'
import { MACHINE_WALLET_PROGRAM_ADDRESS } from '../src/protocol'
import { SigScheme, predictNextExecuteNonce, walletAccountSize } from '../src/wallet-state'

const PROGRAM = new Key(MACHINE_WALLET_PROGRAM_ADDRESS)

/**
 * Stub Connection: only `getAccountInfo` is exercised, so we accept the
 * narrow shape predictNextExecuteNonce actually depends on without dragging
 * the full @solana/web3.js Connection class into the test.
 */
function makeConnection(
  impl: (address: PublicKey) => Promise<AccountInfo<Buffer> | null>,
): Connection {
  return {
    getAccountInfo: vi.fn((address: PublicKey) => impl(address)),
  } as unknown as Connection
}

// Build a synthetic single-authority 'W' account (153-byte header + one slot)
// that survives parseWalletState's full validation. Filler is `0xAA` so a
// mis-aligned read surfaces as a wrong value rather than a coincidental zero;
// only the fields the decoder checks are set (offsets from `state.rs`).
function makeAccountBody(nonce: bigint): Buffer {
  const buf = Buffer.alloc(walletAccountSize(1), 0xaa)
  buf[0] = 0x57 // 'W'
  buf[34] = 1 // threshold
  buf[35] = 1 // authority_count
  buf.writeBigUInt64LE(nonce, 36)
  // root (52) and authority 0 (153): the same WebAuthn key.
  for (const off of [52, 153]) {
    buf[off] = SigScheme.Webauthn
    buf[off + 1] = 0x02
  }
  // pending_root (94) EMPTY: 0xFF || 33 zero bytes, recovery_eta (128) = 0.
  buf[94] = 0xff
  buf.fill(0, 95, 136)
  buf[136] = 0 // recovery_threshold
  // session_nonce (137) and governance_nonce (145) differ from N, so reading
  // the wrong counter as the Execute nonce fails.
  buf.writeBigUInt64LE(0x0b0b_0b0bn, 137)
  buf.writeBigUInt64LE(0x1111_1111n, 145)
  return buf
}

describe('predictNextExecuteNonce', () => {
  const walletAddress = Keypair.generate().publicKey

  it('returns 0n when the wallet PDA has no on-chain account yet', async () => {
    const connection = makeConnection(async () => null)
    const nonce = await predictNextExecuteNonce(connection, walletAddress)
    expect(nonce).toBe(0n)
  })

  it('审计 2026-12-02: a dusted, still-undeployed PDA (system-owned, no data) is 0n, not a parse error', async () => {
    const connection = makeConnection(async () => ({
      data: Buffer.alloc(0),
      executable: false,
      lamports: 890_880,
      owner: Keypair.generate().publicKey,
    }))
    expect(await predictNextExecuteNonce(connection, walletAddress)).toBe(0n)
  })

  it('reads the live nonce as u64 little-endian from offset 36', async () => {
    const connection = makeConnection(async () => ({
      data: makeAccountBody(0x0102030405060708n),
      owner: PROGRAM,
      executable: false,
      lamports: 0,
      rentEpoch: 0,
    }))
    const nonce = await predictNextExecuteNonce(connection, walletAddress)
    expect(nonce).toBe(0x0102030405060708n)
  })

  it('reads the boundary value u64::MAX without overflow', async () => {
    const max = (1n << 64n) - 1n
    const connection = makeConnection(async () => ({
      data: makeAccountBody(max),
      owner: PROGRAM,
      executable: false,
      lamports: 0,
      rentEpoch: 0,
    }))
    expect(await predictNextExecuteNonce(connection, walletAddress)).toBe(max)
  })

  it('refuses a well-formed wallet layout that another program owns: only the program\'s own bytes say who the authorities are', async () => {
    const connection = makeConnection(async () => ({
      data: makeAccountBody(7n),
      owner: Keypair.generate().publicKey,
      executable: false,
      lamports: 0,
      rentEpoch: 0,
    }))
    await expect(predictNextExecuteNonce(connection, walletAddress)).rejects.toThrow(/not the MachineWallet program/)
  })

  it('throws when the account exists but is too short', async () => {
    // One byte short of a one-authority wallet. Contract is "missing ⇒ 0n,
    // malformed ⇒ throw"; this asserts the second branch doesn't silently
    // degrade into the first.
    const connection = makeConnection(async () => ({
      data: makeAccountBody(0n).subarray(0, walletAccountSize(1) - 1),
      owner: PROGRAM,
      executable: false,
      lamports: 0,
      rentEpoch: 0,
    }))
    await expect(
      predictNextExecuteNonce(connection, walletAddress),
    ).rejects.toThrow(/too small/i)
  })

  it('queries getAccountInfo at the wallet PDA with confirmed commitment', async () => {
    const spy = vi.fn(async () => null)
    const connection = { getAccountInfo: spy } as unknown as Connection
    await predictNextExecuteNonce(connection, walletAddress)
    expect(spy).toHaveBeenCalledWith(walletAddress, 'confirmed')
  })
})
