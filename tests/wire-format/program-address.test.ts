// @vitest-environment node
//
// The derivation's correctness bar is exact parity with web3.js
// `findProgramAddressSync`: every PDA the SDK names — wallet, vault, session,
// ephemeral signer — goes through it.
import { describe, it, expect } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import { randomBytes } from '@noble/hashes/utils'
import { findProgramAddress } from '../../src/wire-format/program-address'

describe('findProgramAddress', () => {
  it('matches web3.js on random seeds and programs', () => {
    for (let i = 0; i < 200; i++) {
      const programId = Keypair.generate().publicKey
      const seeds = Array.from({ length: 1 + (i % 4) }, (_, j) => randomBytes((i + j) % 33))
      const [expected, bump] = PublicKey.findProgramAddressSync(seeds, programId)
      const actual = findProgramAddress(seeds, programId.toBytes())
      expect(new PublicKey(actual.address).toBase58()).toBe(expected.toBase58())
      expect(actual.bump).toBe(bump)
    }
  })

  it('refuses seeds the runtime refuses', () => {
    const programId = Keypair.generate().publicKey.toBytes()
    expect(() => findProgramAddress([new Uint8Array(33)], programId)).toThrow(RangeError)
    expect(() => findProgramAddress(Array.from({ length: 16 }, () => new Uint8Array(1)), programId)).toThrow(RangeError)
  })
})
