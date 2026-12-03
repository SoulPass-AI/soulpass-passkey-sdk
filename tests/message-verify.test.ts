import { describe, expect, it } from 'vitest'
import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha2'
import { verifySignedMessage, domainSeparate, base64urlNoPad } from '../src/protocol-entry'

const enc = new TextEncoder()
const privateKey = p256.utils.randomSecretKey()
const publicKey = p256.getPublicKey(privateKey, true)
const message = enc.encode('app.example wants you to sign in\nNonce: 8f1c2a')
const origin = 'https://app.example'

/** What the wallet popup returns for `message`, with each part overridable. */
function assertion(over: {
  client?: Record<string, unknown>
  rpId?: string
  flags?: number
  key?: Uint8Array
} = {}) {
  const client = {
    type: 'webauthn.get',
    challenge: base64urlNoPad(sha256(domainSeparate(origin, message))),
    origin: 'https://soulpass.ai',
    crossOrigin: false,
    ...over.client,
  }
  const clientDataJSON = enc.encode(JSON.stringify(client))
  const authenticatorData = new Uint8Array([
    ...sha256(enc.encode(over.rpId ?? 'soulpass.ai')), over.flags ?? 0x05, 0, 0, 0, 1,
  ])
  const digest = sha256(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]))
  const signature = p256.sign(digest, over.key ?? privateKey, { prehash: false }).toDERRawBytes()
  return { message, origin, signature, authenticatorData, clientDataJSON, publicKey }
}

describe('verifySignedMessage', () => {
  it('accepts a user-verified assertion over the origin-bound message', () => {
    expect(verifySignedMessage(assertion())).toBe(true)
  })

  it.each([
    ['another message', { ...assertion(), message: enc.encode('something else') }],
    ['a signature another site requested', { ...assertion(), origin: 'https://other.example' }],
    ['a raw-message challenge (no domain separation)', assertion({ client: { challenge: base64urlNoPad(sha256(message)) } })],
    ['the unbound v1 preimage', assertion({ client: { challenge: base64urlNoPad(sha256(new Uint8Array([
      ...enc.encode('\x19SoulPass Signed Message:\n'), message.length, 0, 0, 0, ...message,
    ]))) } })],
    ['a webauthn.create ceremony', assertion({ client: { type: 'webauthn.create' } })],
    ['an origin off the wallet allowlist', assertion({ client: { origin: 'https://evil.example' } })],
    ['the test wallet on mainnet', assertion({ client: { origin: 'https://test.soulpass.ai' } })],
    ['a cross-origin ceremony', assertion({ client: { crossOrigin: true } })],
    ['another rpId', assertion({ rpId: 'evil.example' })],
    ['no user verification', assertion({ flags: 0x01 })],
    ['no user presence', assertion({ flags: 0x04 })],
    ['another key', assertion({ key: p256.utils.randomSecretKey() })],
    ['a malformed signature', { ...assertion(), signature: new Uint8Array([0x30, 0]) }],
    ['clientDataJSON that is not JSON', { ...assertion(), clientDataJSON: enc.encode('{') }],
    ['short authenticatorData', { ...assertion(), authenticatorData: new Uint8Array(36) }],
  ])('refuses %s', (_name, input) => {
    expect(verifySignedMessage(input)).toBe(false)
  })

  it.each(['https://app.example/', 'app.example', 'null'])('throws on the non-origin %s instead of answering false', (bad) => {
    expect(() => verifySignedMessage({ ...assertion(), origin: bad })).toThrow(TypeError)
  })

  it('accepts the test wallet only for a devnet deployment', () => {
    const input = assertion({ client: { origin: 'https://test.soulpass.ai' } })
    expect(verifySignedMessage({ ...input, deployment: 'devnet' })).toBe(true)
  })
})
