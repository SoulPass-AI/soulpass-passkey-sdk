// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { Connection, Keypair, PublicKey, SystemProgram } from '@solana/web3.js'
import golden from './fixtures/solana-v2-ml-dsa-44-tx.json'
import {
  compileV1Transaction, optimizeV1Transaction, SOLANA_SIMULATION_RESOURCES, SolanaTransaction, solanaTypedSignerAddress,
  type SolanaTypedSigner,
} from '../src/solana-transaction'

const bytesOf = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'))
const sponsor = Keypair.fromSeed(new Uint8Array(32).fill(1))
const typed = SolanaTransaction.deserialize(bytesOf(golden.transactions[0].transaction)).typedSigners[0]!

/** What a client hands the sponsor: the typed signer has signed, the Ed25519 fee payer has not. */
function sponsored(signer: SolanaTypedSigner = typed, signatureByte = 7): Uint8Array {
  const v1 = compileV1Transaction({
    payerKey: sponsor.publicKey, recentBlockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(), config: SOLANA_SIMULATION_RESOURCES,
    instructions: [SystemProgram.transfer({ fromPubkey: solanaTypedSignerAddress(signer), toPubkey: sponsor.publicKey, lamports: 1n })],
  }).message.serialize()
  v1[0] = 0x82
  return Uint8Array.from(Buffer.concat([
    v1, Buffer.alloc(65), Buffer.from([1, signer.bump]), signer.publicKey, Buffer.alloc(2420, signatureByte),
  ]))
}

describe('v2 transactions (SIMD-0759)', () => {
  it.each(golden.transactions)('$name: round trips the shared vector and derives its ID', ({ transaction, id }) => {
    const tx = SolanaTransaction.deserialize(bytesOf(transaction))
    expect(tx.version).toBe(2)
    expect(tx.serialize()).toEqual(bytesOf(transaction))
    expect(solanaTypedSignerAddress(tx.typedSigners[0]!).equals(tx.message.staticAccountKeys[0])).toBe(true)
    expect(tx.id()).toBe(id)
  })

  it('the fee payer signs beside a typed signer: over the v2 message, leaving the ID and the other signature alone', () => {
    const tx = SolanaTransaction.deserialize(sponsored())
    const id = tx.id()
    tx.sign([sponsor])
    const signed = SolanaTransaction.deserialize(tx.serialize())
    expect(signed.id()).toBe(id)
    expect(signed.typedSigners).toEqual([null, typed])
    expect(signed.signatures[1]).toEqual(new Uint8Array(2420).fill(7))
    const message = signed.message.serialize()
    expect(message[0]).toBe(0x82)
    expect(ed25519.verify(signed.signatures[0], message, sponsor.publicKey.toBytes())).toBe(true)
  })

  it('refuses truncation, trailing bytes, an unknown scheme, and a key that is not the signer it stands for', () => {
    const bytes = sponsored()
    const signatures = bytes.length - 65 - 3734
    expect(() => SolanaTransaction.deserialize(bytes.slice(0, -1))).toThrow('Truncated')
    expect(() => SolanaTransaction.deserialize(new Uint8Array([...bytes, 0]))).toThrow('Noncanonical')
    const scheme = bytes.slice(); scheme[signatures] = 2
    expect(() => SolanaTransaction.deserialize(scheme)).toThrow('Unknown signature scheme 2')
    const bump = bytes.slice(); bump[signatures + 66] ^= 1
    expect(() => SolanaTransaction.deserialize(bump)).toThrow('typed signer')
    const asV1 = bytes.slice(); asV1[0] = 0x81
    expect(() => SolanaTransaction.deserialize(asV1)).toThrow()
  })

  it('takes 8192 bytes and not one more', () => {
    const at = (size: number) => {
      const build = (n: number) => {
        const m = compileV1Transaction({
          payerKey: solanaTypedSignerAddress(typed), recentBlockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(), config: SOLANA_SIMULATION_RESOURCES,
          instructions: Array.from({ length: 2 }, (_, i) => ({ programId: SystemProgram.programId, keys: [], data: Buffer.alloc(i ? n : 0) })),
        }).message.serialize()
        m[0] = 0x82
        return Uint8Array.from(Buffer.concat([m, Buffer.from([1, typed.bump]), typed.publicKey, Buffer.alloc(2420)]))
      }
      // The v1 compiler caps the message, so the last instruction's data is grown on the wire.
      const base = build(0)
      const extra = size - base.length
      const messageLength = base.length - 3734
      const grown = Buffer.concat([base.subarray(0, messageLength), Buffer.alloc(extra), base.subarray(messageLength)])
      grown.writeUInt16LE(extra, messageLength - 2)
      return Uint8Array.from(grown)
    }
    expect(SolanaTransaction.deserialize(at(8192)).serialize()).toHaveLength(8192)
    expect(() => SolanaTransaction.deserialize(at(8193))).toThrow('8192')
  })

  it('is never recompiled as v1 by the resource optimizer', async () => {
    await expect(optimizeV1Transaction(new Connection('https://rpc.test.invalid'), SolanaTransaction.deserialize(sponsored()))).rejects.toThrow('v1')
  })
})
