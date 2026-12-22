// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import { hexToBytes } from '@noble/hashes/utils'
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import golden from './fixtures/solana-v2-ml-dsa-44-tx.json'
import {
  compileV2Transaction, normalizeDappTransaction, optimizeV1Transaction, optimizeV2Transaction, SOLANA_SIMULATION_RESOURCES, SolanaTransaction, SolanaTransactionCapacityError, solanaTypedSignerAddress,
} from '../src/solana-transaction'

const sponsor = Keypair.fromSeed(new Uint8Array(32).fill(1))
const typed = SolanaTransaction.deserialize(hexToBytes(golden.transactions[0].transaction)).typedSigners[0]!

const recentBlockhash = new PublicKey(new Uint8Array(32).fill(3)).toBase58()

const unsigned = () => compileV2Transaction({
  payerKey: sponsor.publicKey, recentBlockhash, config: SOLANA_SIMULATION_RESOURCES, typedSigners: [typed],
  instructions: [SystemProgram.transfer({ fromPubkey: solanaTypedSignerAddress(typed), toPubkey: sponsor.publicKey, lamports: 1n })],
})

/** What a client hands the sponsor: the typed signer has signed, the Ed25519 fee payer has not. */
function sponsored(): Uint8Array {
  const tx = unsigned()
  tx.addTypedSignature({ publicKey: typed.publicKey, signature: new Uint8Array(2420).fill(7) })
  return tx.serialize()
}

describe('v2 transactions (SIMD-0759)', () => {
  it.each(golden.transactions)('$name: round trips the shared vector and derives its ID', ({ transaction, id }) => {
    const tx = SolanaTransaction.deserialize(hexToBytes(transaction))
    expect(tx.version).toBe(2)
    expect(tx.serialize()).toEqual(hexToBytes(transaction))
    expect(solanaTypedSignerAddress(tx.typedSigners[0]!).equals(tx.message.staticAccountKeys[0])).toBe(true)
    expect(tx.id()).toBe(id)
  })

  it.each(golden.transactions)('$name: compiles to the bytes of the shared vector from its instructions', ({ transaction }) => {
    const signed = SolanaTransaction.deserialize(hexToBytes(transaction))
    const typedSigners = signed.typedSigners.filter(signer => signer !== null)
    const tx = compileV2Transaction({
      payerKey: signed.message.staticAccountKeys[0], recentBlockhash: signed.message.recentBlockhash,
      instructions: signed.message.instructions(), config: signed.message.config, typedSigners,
    })
    signed.typedSigners.forEach((signer, i) => { if (signer) tx.addTypedSignature({ publicKey: signer.publicKey, signature: signed.signatures[i] }) })
    expect(tx.serialize()).toEqual(hexToBytes(transaction))
  })

  it('refuses a typed signer no instruction names, and a typed signature of another key or length', () => {
    const args = {
      payerKey: sponsor.publicKey, recentBlockhash, config: SOLANA_SIMULATION_RESOURCES, typedSigners: [typed],
      instructions: [SystemProgram.transfer({ fromPubkey: sponsor.publicKey, toPubkey: sponsor.publicKey, lamports: 1n })],
    }
    expect(() => compileV2Transaction(args)).toThrow('typed signer')
    const tx = SolanaTransaction.deserialize(sponsored())
    expect(() => tx.addTypedSignature({ publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) })).toThrow('typed signature')
    expect(() => tx.addTypedSignature({ publicKey: typed.publicKey, signature: new Uint8Array(64) })).toThrow('typed signature')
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
    const bump = bytes.slice(); bump[signatures + 66] = typed.bump - 1
    expect(() => SolanaTransaction.deserialize(bump)).toThrow('typed signer')
    const onCurve = bytes.slice(); onCurve[signatures + 66] = typed.bump + 1
    expect(() => SolanaTransaction.deserialize(onCurve)).toThrow('off the curve')
    const asV1 = bytes.slice(); asV1[0] = 0x81
    expect(() => SolanaTransaction.deserialize(asV1)).toThrow()
  })

  it('takes 8192 bytes and not one more', () => {
    const at = (size: number) => {
      const build = (n: number) => compileV2Transaction({
        payerKey: solanaTypedSignerAddress(typed), recentBlockhash, config: SOLANA_SIMULATION_RESOURCES, typedSigners: [typed],
        instructions: [new TransactionInstruction({ programId: SystemProgram.programId, keys: [], data: Buffer.alloc(n) })],
      }).serialize()
      return build(size - build(0).length)
    }
    expect(SolanaTransaction.deserialize(at(8192)).serialize()).toHaveLength(8192)
    expect(() => at(8193)).toThrow(SolanaTransactionCapacityError)
  })

  it('is never recompiled as v1 by the resource optimizer', async () => {
    await expect(optimizeV1Transaction(new Connection('https://rpc.test.invalid'), SolanaTransaction.deserialize(sponsored()))).rejects.toThrow('v1')
  })

  it('is never rewrapped as a dApp draft, which would drop its typed signers', async () => {
    await expect(normalizeDappTransaction(unsigned(), new Connection('https://rpc.test.invalid'))).rejects.toThrow('v2')
  })

  it('measures an unsigned v2 with its typed signers in place, and refuses one already signed', async () => {
    const probes: string[] = []
    const rpc = async (method: string, params: readonly unknown[]) => {
      expect(method).toBe('simulateTransaction')
      probes.push(params[0] as string)
      return { value: { err: null, unitsConsumed: 1000, loadedAccountsDataSize: 1000 } }
    }
    const options = { computeUnitPriceMicroLamports: '0' }
    const tx = await optimizeV2Transaction(rpc, unsigned(), options)
    expect(SolanaTransaction.deserialize(Uint8Array.from(Buffer.from(probes[0], 'base64'))).typedSigners).toEqual([null, typed])
    expect(tx.version).toBe(2)
    expect(tx.typedSigners).toEqual([null, typed])
    expect(tx.message.config.computeUnitLimit).toBe(1100)
    await expect(optimizeV2Transaction(rpc, SolanaTransaction.deserialize(sponsored()), options)).rejects.toThrow('before signing')
  })
})
