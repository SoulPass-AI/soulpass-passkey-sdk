// @vitest-environment node
//
// The decoder's correctness bar is exact parity with web3.js `PublicKey` —
// inner_hash feeds the WebAuthn challenge, so a one-byte disagreement is a
// silent MessageMismatch at submit time. Random keypairs + the all-zero system
// program cover both the numeric path and the leading-`1` (zero byte) path.
import { describe, it, expect } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import { base58ToPubkeyBytes, isBase58Signature } from '../../src/wire-format/base58'
import { getBase58Decoder } from '@solana/kit'

describe('base58ToPubkeyBytes', () => {
  it('matches PublicKey.toBytes() for random keypairs', () => {
    for (let i = 0; i < 32; i++) {
      const key = Keypair.generate().publicKey
      expect(base58ToPubkeyBytes(key.toBase58())).toEqual(key.toBytes())
    }
  })

  it('decodes the system program (all leading 1s → all zero bytes)', () => {
    const systemProgram = '11111111111111111111111111111111'
    expect(base58ToPubkeyBytes(systemProgram)).toEqual(
      new PublicKey(systemProgram).toBytes(),
    )
  })

  it('rejects characters outside the base58 alphabet', () => {
    for (const bad of ['0', 'O', 'I', 'l']) {
      const value = `${bad}${Keypair.generate().publicKey.toBase58().slice(1)}`
      expect(() => base58ToPubkeyBytes(value)).toThrow(RangeError)
    }
  })

  it('rejects values that do not decode to exactly 32 bytes', () => {
    expect(() => base58ToPubkeyBytes('')).toThrow(RangeError)
    expect(() => base58ToPubkeyBytes('abc')).toThrow(RangeError)
    // A valid encoding with an extra leading '1' claims 33 decoded bytes.
    expect(() =>
      base58ToPubkeyBytes(`1${Keypair.generate().publicKey.toBase58()}`),
    ).toThrow(RangeError)
    // 45 chars exceeds the 44-char ceiling for 32-byte values.
    expect(() => base58ToPubkeyBytes('2'.repeat(45))).toThrow(RangeError)
  })
})

/** bytes → base58 text (kit names it from the string's side: a decoder). */
const b58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes)

describe('isBase58Signature', () => {
  it('accepts exactly 64 bytes, leading zero bytes included', () => {
    const sig = new Uint8Array(64).map((_, i) => (i * 37 + 11) & 0xff)
    expect(isBase58Signature(b58(sig))).toBe(true)
    sig.fill(0, 0, 3)
    expect(isBase58Signature(b58(sig))).toBe(true)
  })

  it.each([
    ['63 bytes', b58(new Uint8Array(63).fill(9))],
    ['65 bytes', b58(new Uint8Array(65).fill(9))],
    ['a 32-byte pubkey', '11111111111111111111111111111111'],
    ['a non-alphabet character', '0'.repeat(88)],
    ['empty', ''],
    ['a non-string', 42],
  ])('refuses %s', (_name, value) => {
    expect(isBase58Signature(value)).toBe(false)
  })
})
