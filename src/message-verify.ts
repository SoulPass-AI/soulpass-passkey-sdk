/**
 * Verifier for `signMessage` results — the dApp-side half of the signed-message
 * contract. The wallet returns a bare WebAuthn assertion; checking it means
 * recomputing the challenge, reading clientDataJSON and authenticatorData, and
 * verifying the P-256 signature, each of which is easy to skip by accident.
 */

import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha256'
import { base64urlNoPad } from './encoding'
import { derToRawEcdsaSignature } from './p256'
import { domainSeparate } from './wire-format/message-domain'
import type { MachineWalletDeployment } from './wire-format/signed-message'
import { SOULPASS_RP_ID, isAllowedWebAuthnOrigin } from './wire-format/webauthn'

export interface SignedMessageInput {
  /** The exact bytes passed to `signMessage`. */
  message: Uint8Array
  /** `signMessage` result fields, as returned. */
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  /**
   * The 33-byte compressed P-256 key the signature must verify under. It must
   * be a WebAuthn authority of the wallet you expect (`getWalletState(...)
   * .authorities`): a valid signature under some other key proves nothing
   * about that wallet.
   */
  publicKey: Uint8Array
  /** Which wallet origins count (default `mainnet`: `https://soulpass.ai` only). */
  deployment?: MachineWalletDeployment
}

const FLAG_UP = 0x01
const FLAG_UV = 0x04
const RP_ID_HASH = sha256(new TextEncoder().encode(SOULPASS_RP_ID))

/**
 * Whether `signature` is a user-verified SoulPass passkey assertion over
 * `message` by `publicKey`: challenge = base64url(SHA-256(domainSeparate(message))),
 * `type` = `webauthn.get`, `origin` on the deployment's wallet allowlist and not
 * cross-origin, rpIdHash = SHA-256(`soulpass.ai`), UP and UV set, and the ECDSA
 * signature valid over `authenticatorData ‖ SHA-256(clientDataJSON)`.
 *
 * It does not say which site asked for the signature: the signed bytes are the
 * message alone, so the message itself must name your domain and carry a
 * fresh nonce you issued (see README "Verifying a signed message").
 */
export function verifySignedMessage(input: SignedMessageInput): boolean {
  const { message, signature, authenticatorData, clientDataJSON, publicKey } = input
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown }
  try {
    client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clientDataJSON))
  } catch {
    return false
  }
  if (client === null || typeof client !== 'object'
    || client.type !== 'webauthn.get'
    || client.challenge !== base64urlNoPad(sha256(domainSeparate(message)))
    || typeof client.origin !== 'string'
    || !isAllowedWebAuthnOrigin(client.origin, input.deployment ?? 'mainnet')
    || client.crossOrigin === true) return false

  if (authenticatorData.length < 37
    || !RP_ID_HASH.every((b, i) => authenticatorData[i] === b)
    || (authenticatorData[32] & (FLAG_UP | FLAG_UV)) !== (FLAG_UP | FLAG_UV)) return false

  let raw: Uint8Array
  try {
    raw = derToRawEcdsaSignature(signature)
  } catch {
    return false
  }
  const signed = sha256(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]))
  try {
    return p256.verify(raw, signed, publicKey, { prehash: false })
  } catch {
    return false
  }
}
