/**
 * `AuthoritySlot` (`state.rs`): `sig_scheme(1) || pubkey(33)`, the on-chain
 * form of one authority in the wallet's set, its root, its pending root and a
 * session's creator. Decoded here once for `wallet-state.ts` and
 * `session-state.ts`.
 */

import { AUTHORITY_SLOT_SIZE } from './constants';

/**
 * Authority signature schemes (mirror `state.rs::SIG_SCHEME_*`). The chain
 * routes a stored authority to its verifier by this tag; **registering the
 * wrong scheme silently locks the signer out**. 0 and 2 are never reused.
 */
export const SigScheme = {
  /** Ed25519 — session keys + Ed25519 hardware. */
  Ed25519: 1,
  /** ML-DSA-44 — the key signs the transaction itself, as a v2 typed signer; no detached evidence. */
  MlDsa44: 3,
} as const;

export type SigSchemeValue = (typeof SigScheme)[keyof typeof SigScheme];

/** `AuthoritySlot::is_known_scheme`. */
function isKnownSigScheme(b: number): b is SigSchemeValue {
  return (Object.values(SigScheme) as number[]).includes(b);
}

/**
 * One decoded authority slot. `pubkey` is the raw 33-byte STORAGE form, not
 * the key itself: an `Ed25519` slot holds the 32-byte key and a trailing
 * `0x00`, an `MlDsa44` slot `SHA-256(public key) ‖ bump`, from which the
 * signer address derives.
 */
export interface WalletAuthoritySlot {
  sigScheme: SigSchemeValue;
  /**
   * 33-byte authority slot bytes (see storage-form note above). A **copy**,
   * not a view onto the caller's buffer — deliberately, since parsed states
   * get cached and a `subarray` would pin the whole RPC buffer alive.
   */
  pubkey: Uint8Array;
}

/**
 * Decode the slot at `off`, rejecting an unknown `sig_scheme`: this build
 * can't tell which verifier such an authority routes to, and guessing
 * silently locks the signer out. `what` names the slot in the error.
 */
export function readKnownSlot(data: Uint8Array, off: number, what: string): WalletAuthoritySlot {
  const sigScheme = data[off];
  if (!isKnownSigScheme(sigScheme)) {
    throw new Error(`Unknown ${what} sig_scheme byte: ${sigScheme}`);
  }
  return { sigScheme, pubkey: data.slice(off + 1, off + AUTHORITY_SLOT_SIZE) };
}
