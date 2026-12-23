/**
 * Verifier for `signMessage` — the dApp-side half of the signed-message
 * contract. Run it on your server, never in the page that asked.
 */

import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { PublicKey, type Connection } from '@solana/web3.js'
import type { StatePdaKey } from './types'
import { SigScheme, WalletNotDeployedError, findAuthority, getWalletState } from './wallet-state'
import { MAIN_VAULT_INDEX } from './wire-format/constants'
import { domainSeparate } from './wire-format/message-domain'
import { decodeMessageSignature } from './wire-format/message-signature'
import { deriveVaultPda, deriveWalletPda } from './wire-format/pda'
import { mlDsa44SlotKey } from './wire-format/typed-signer'

export interface SignedMessageInput {
  /** The exact bytes passed to `signMessage`. */
  message: Uint8Array
  /**
   * The serialized origin of the page that called `signMessage`
   * (`https://app.example`), not your API server's if they differ. Pass your
   * own constant, never one the client sent. Throws `TypeError` if it is not
   * a serialized origin.
   */
  origin: string
  /** The address that claims to have signed: the wallet's `publicKey`. */
  address: PublicKey
  /** What `signMessage` returned. */
  signature: Uint8Array
}

/**
 * Whether `address` signed `message` for `origin`: the ML-DSA-44 signature is
 * valid, `address` is the main vault of the wallet it names, and the key can act
 * for that wallet alone: it is an authority and the wallet's threshold is 1. The
 * chain says so; a wallet not on chain yet has exactly one authority, the key its
 * address derives from.
 *
 * `true` does not prove freshness: put a single-use nonce you issued in the
 * message and consume it here. A failed chain read throws; it is not a `false`.
 */
export async function verifySignedMessage(
  connection: Connection,
  { message, origin, address, signature }: SignedMessageInput,
): Promise<boolean> {
  const signed = domainSeparate(origin, message)
  const parts = decodeMessageSignature(signature)
  if (parts === null) return false

  const wallet = new PublicKey(parts.wallet) as StatePdaKey
  if (!deriveVaultPda(wallet, MAIN_VAULT_INDEX).address.equals(address)) return false
  if (!ml_dsa44.verify(parts.signature, signed, parts.publicKey)) return false

  const slot = mlDsa44SlotKey(parts.publicKey)
  try {
    const state = await getWalletState(connection, wallet)
    return state.threshold === 1 && findAuthority(state, { sigScheme: SigScheme.MlDsa44, pubkey: slot }) !== -1
  } catch (e) {
    if (!(e instanceof WalletNotDeployedError)) throw e
    return deriveWalletPda(slot).address.equals(wallet)
  }
}
