/** Verifier for `signMessage`. Run it on your server, never in the page that asked. */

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
  message: Uint8Array
  /**
   * The origin of the page that called `signMessage`. Pass your own constant, never one the client sent. Throws
   * `TypeError` if it is not a serialized origin.
   */
  origin: string
  address: PublicKey
  signature: Uint8Array
}

/**
 * True when `address` signed `message` for `origin` and that key alone can act for the wallet (threshold 1). Not
 * proof of freshness: put a single-use nonce in the message. A failed chain read throws.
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
