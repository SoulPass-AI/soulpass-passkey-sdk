// @vitest-environment node
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { PublicKey, SystemProgram, type AccountInfo, type Connection } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { MACHINE_WALLET_PROGRAM_ADDRESS, domainSeparate, encodeMessageSignature, verifySignedMessage } from '../src/protocol-entry'
import { deriveVaultPda, deriveWalletPda } from '../src/wire-format/pda'
import { mlDsa44SlotKey } from '../src/wire-format/typed-signer'
import { SigScheme, walletAccountSize } from '../src/wallet-state'

const enc = new TextEncoder()
const origin = 'https://app.example'
const message = enc.encode('app.example wants you to sign in\nNonce: 8f1c2a')

function keyOf(seedByte: number) {
  const { publicKey, secretKey } = ml_dsa44.keygen(new Uint8Array(32).fill(seedByte))
  const slot = mlDsa44SlotKey(publicKey)
  // extraEntropy off: the vectors below are reproducible.
  const sign = (bytes: Uint8Array, context?: Uint8Array) => ml_dsa44.sign(bytes, secretKey, { extraEntropy: false, context })
  return { publicKey, slot, sign }
}

const founder = keyOf(1)
const device = keyOf(2)
const wallet = deriveWalletPda(founder.slot).address
const vault = (index: number) => deriveVaultPda(wallet, index).address

type Slot = readonly [scheme: number, key: Uint8Array]

/** A wallet account as the program writes it: root = first authority, no recovery pending. */
function walletAccount(slots: readonly Slot[], threshold = 1) {
  const data = new Uint8Array(walletAccountSize(slots.length))
  data[0] = 0x57
  data[34] = threshold
  data[35] = slots.length
  data[94] = 0xff
  slots.forEach(([scheme, key], i) => data.set([scheme, ...key], 153 + 34 * i))
  data.set(data.subarray(153, 187), 52)
  return { owner: MACHINE_WALLET_PROGRAM_ADDRESS, dataBase64: Buffer.from(data).toString('base64') }
}

const signature = (key: typeof founder, over: { sig?: Uint8Array; wallet?: Uint8Array } = {}) =>
  encodeMessageSignature({
    wallet: over.wallet ?? wallet.toBytes(),
    publicKey: key.publicKey,
    signature: over.sig ?? key.sign(domainSeparate(origin, message)),
  })
const edited = (bytes: Uint8Array, at: number, value: number) => {
  const out = bytes.slice()
  out[at] = value
  return out
}

const PQ = SigScheme.MlDsa44
const deployed = walletAccount([[PQ, founder.slot]])
const base = { origin, message, address: vault(0), signature: signature(founder), account: deployed as null | typeof deployed }

const CASES: { name: string; expect: 'valid' | 'invalid' | 'error'; input: typeof base }[] = [
  { name: 'an authority of a wallet on chain', expect: 'valid', input: base },
  { name: 'the founding key of a wallet not on chain', expect: 'valid', input: { ...base, account: null } },
  { name: 'the founding key of an address that only holds SOL', expect: 'valid', input: { ...base, account: { owner: SystemProgram.programId.toBase58(), dataBase64: '' } } },
  { name: 'a second device of the wallet', expect: 'valid', input: { ...base, signature: signature(device), account: walletAccount([[PQ, founder.slot], [PQ, device.slot]]) } },

  { name: 'one key of a wallet that needs two', expect: 'invalid', input: { ...base, account: walletAccount([[PQ, founder.slot], [PQ, device.slot]], 2) } },
  { name: 'the founding key after it was removed', expect: 'invalid', input: { ...base, account: walletAccount([[PQ, device.slot]]) } },
  { name: 'a key that never belonged to the wallet', expect: 'invalid', input: { ...base, signature: signature(device) } },
  { name: 'a key that did not found a wallet not on chain', expect: 'invalid', input: { ...base, signature: signature(device), account: null } },
  // An Ed25519 slot ends in a zero byte, so this is all of a key's slot that can stand under scheme 1.
  { name: 'the same key bytes registered under another scheme', expect: 'invalid', input: { ...base, signature: signature(device), account: walletAccount([[PQ, founder.slot], [SigScheme.Ed25519, edited(device.slot, 32, 0)]]) } },
  { name: 'the address of another vault of the wallet', expect: 'invalid', input: { ...base, address: vault(1) } },
  { name: 'the wallet PDA in place of the address', expect: 'invalid', input: { ...base, address: wallet as PublicKey as typeof base.address } },
  { name: 'another message', expect: 'invalid', input: { ...base, message: enc.encode('something else') } },
  { name: 'a signature another site requested', expect: 'invalid', input: { ...base, origin: 'https://other.example' } },
  { name: 'a signature over the bare message', expect: 'invalid', input: { ...base, signature: signature(founder, { sig: founder.sign(message) }) } },
  { name: 'a signature under a transaction context', expect: 'invalid', input: { ...base, signature: signature(founder, { sig: founder.sign(domainSeparate(origin, message), new Uint8Array(32).fill(9)) }) } },
  { name: 'an altered signature', expect: 'invalid', input: { ...base, signature: edited(base.signature, 1400, base.signature[1400]! ^ 1) } },
  { name: 'another scheme byte', expect: 'invalid', input: { ...base, signature: edited(base.signature, 0, 2) } },
  { name: 'a truncated signature', expect: 'invalid', input: { ...base, signature: base.signature.slice(0, -1) } },
  { name: 'an Ed25519-sized signature', expect: 'invalid', input: { ...base, signature: new Uint8Array(64) } },

  { name: 'an account another program owns', expect: 'error', input: { ...base, account: { ...deployed, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' } } },
  { name: 'account bytes the program would refuse', expect: 'error', input: { ...base, account: { ...deployed, dataBase64: Buffer.alloc(187, 1).toString('base64') } } },
]

function chainHolding(at: PublicKey, account: (typeof base)['account']): Connection {
  return {
    getAccountInfo: async (asked: PublicKey) => {
      expect(asked.toBase58()).toBe(at.toBase58())
      return account && ({ owner: new PublicKey(account.owner), data: Buffer.from(account.dataBase64, 'base64') } as AccountInfo<Buffer>)
    },
  } as unknown as Connection
}

describe('verifySignedMessage', () => {
  it.each(CASES)('$expect: $name', async ({ expect: outcome, input: { account, ...input } }) => {
    const verdict = verifySignedMessage(chainHolding(wallet, account), input)
    if (outcome === 'error') await expect(verdict).rejects.toThrow()
    else await expect(verdict).resolves.toBe(outcome === 'valid')
  })

  it.each([0, SigScheme.Ed25519, 2])('never takes the key whose whole slot is listed under scheme %i', async (scheme) => {
    const account = walletAccount([[PQ, founder.slot], [scheme, device.slot]])
    await expect(verifySignedMessage(chainHolding(wallet, account), { ...base, signature: signature(device) })).rejects.toThrow(/slot 1/)
  })

  it('passes a failed chain read on instead of answering false', async () => {
    const down = { getAccountInfo: async () => { throw new Error('rpc down') } } as unknown as Connection
    await expect(verifySignedMessage(down, base)).rejects.toThrow('rpc down')
  })

  it.each(['https://app.example/', 'app.example', 'null'])('throws on the non-origin %s', async (bad) => {
    await expect(verifySignedMessage(chainHolding(wallet, deployed), { ...base, origin: bad })).rejects.toThrow(TypeError)
  })

  it('message-signature-vectors.json holds these cases (other verifiers copy it byte for byte)', async () => {
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
    const file = {
      description:
        'What a verifier of SoulPass signMessage must answer. signatureBase64 = 0x03 || wallet PDA(32) || ML-DSA-44 public key(1312) || signature(2420); account = what the chain holds at the wallet PDA (null: nothing). "error" = refuse to answer, never "invalid". Source of truth: soulpass-passkey-sdk tests/message-verify.test.ts.',
      cases: CASES.map(({ name, expect: outcome, input }) => ({
        name,
        expect: outcome,
        origin: input.origin,
        messageHex: hex(input.message),
        address: input.address.toBase58(),
        wallet: wallet.toBase58(),
        signatureBase64: Buffer.from(input.signature).toString('base64'),
        account: input.account,
      })),
    }
    await expect(JSON.stringify(file, null, 2) + '\n').toMatchFileSnapshot('./fixtures/message-signature-vectors.json')
  })
})
