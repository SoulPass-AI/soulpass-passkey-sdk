import { describe, it, expect, vi } from 'vitest'
import { Keypair, PublicKey as Key } from '@solana/web3.js'
import type { AccountInfo, Connection, PublicKey } from '@solana/web3.js'
import { MACHINE_WALLET_PROGRAM_ADDRESS } from '../src/protocol'
import { SigScheme, predictNextExecuteNonce, walletAccountSize } from '../src/wallet-state'

const PROGRAM = new Key(MACHINE_WALLET_PROGRAM_ADDRESS)

function makeConnection(
  impl: (address: PublicKey) => Promise<AccountInfo<Buffer> | null>,
): Connection {
  return {
    getAccountInfo: vi.fn((address: PublicKey) => impl(address)),
  } as unknown as Connection
}

// Offsets from `state.rs`; the 0xAA filler makes a misaligned read visible.
function makeAccountBody(nonce: bigint): Buffer {
  const buf = Buffer.alloc(walletAccountSize(1), 0xaa)
  buf[0] = 0x57
  buf[34] = 1
  buf[35] = 1
  buf.writeBigUInt64LE(nonce, 36)
  // root (52) and authority 0 (153): the same key.
  for (const off of [52, 153]) buf[off] = SigScheme.MlDsa44
  // pending_root (94) EMPTY: 0xFF || 33 zero bytes, recovery_eta (128) = 0.
  buf[94] = 0xff
  buf.fill(0, 95, 136)
  buf[136] = 0
  // session_nonce (137) and governance_nonce (145) differ from N.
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
