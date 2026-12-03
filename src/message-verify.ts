/**
 * Verifier for `signMessage` results — the dApp-side half of the signed-message
 * contract. The wallet returns a bare WebAuthn assertion; checking it means
 * recomputing the challenge, reading clientDataJSON and authenticatorData, and
 * verifying the P-256 signature, each of which is easy to skip by accident.
 */

import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha2'
import { base64urlNoPad } from './encoding'
import { derToRawEcdsaSignature } from './p256'
import { domainSeparate } from './wire-format/message-domain'
import type { MachineWalletDeployment } from './wire-format/signed-message'
import { SOULPASS_RP_ID, isAllowedWebAuthnOrigin } from './wire-format/webauthn'

export interface SignedMessageInput {
  /** The exact bytes passed to `signMessage`. */
  message: Uint8Array
  /**
   * Your own origin: the serialized origin of the page that called
   * `signMessage` (its `window.location.origin`, e.g. `https://app.example`),
   * not your API server's if they differ. The wallet signs the opener origin
   * the browser reported to it, so a signature made for any other site does
   * not verify here. Throws `TypeError` if it is not a serialized origin.
   */
  origin: string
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
 * `message`, requested by `origin`, by `publicKey`:
 * challenge = base64url(SHA-256(domainSeparate(origin, message))),
 * `type` = `webauthn.get`, `origin` on the deployment's wallet allowlist and not
 * cross-origin, rpIdHash = SHA-256(`soulpass.ai`), UP and UV set, and the ECDSA
 * signature valid over `authenticatorData ‖ SHA-256(clientDataJSON)`.
 *
 * `true` proves that `origin` asked and the key's holder approved; it does not
 * prove freshness or which wallet. You still check that the message carries a
 * single-use nonce you issued (a signature replays to the same origin) and that
 * `publicKey` is an authority of the wallet you expect (see README
 * "Verifying a signed message").
 */
export function verifySignedMessage(input: SignedMessageInput): boolean {
  const { message, origin, signature, authenticatorData, clientDataJSON, publicKey } = input
  // Before parsing anything: a malformed `origin` is the caller's bug and throws.
  const challenge = base64urlNoPad(sha256(domainSeparate(origin, message)))
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown }
  try {
    client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clientDataJSON))
  } catch {
    return false
  }
  if (client === null || typeof client !== 'object'
    || client.type !== 'webauthn.get'
    || client.challenge !== challenge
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
