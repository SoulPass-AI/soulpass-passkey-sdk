import { AUTHORITY_SLOT_SIZE } from './constants';

/**
 * Mirrors `state.rs::SIG_SCHEME_*`; registering the wrong scheme silently locks the signer out. 0 and 2 are never
 * reused.
 */
export const SigScheme = {
  Ed25519: 1,
  MlDsa44: 3,
} as const;

export type SigSchemeValue = (typeof SigScheme)[keyof typeof SigScheme];

function isKnownSigScheme(b: number): b is SigSchemeValue {
  return (Object.values(SigScheme) as number[]).includes(b);
}

/** `pubkey` is the 33-byte storage form: Ed25519 key ‖ 0x00, or `SHA-256(ML-DSA-44 public key) ‖ bump`. */
export interface WalletAuthoritySlot {
  sigScheme: SigSchemeValue;
  /** A copy, so a cached state does not pin the RPC buffer. */
  pubkey: Uint8Array;
}

/** Throws on an unknown `sig_scheme` instead of guessing. */
export function readKnownSlot(data: Uint8Array, off: number, what: string): WalletAuthoritySlot {
  const sigScheme = data[off];
  if (!isKnownSigScheme(sigScheme)) {
    throw new Error(`Unknown ${what} sig_scheme byte: ${sigScheme}`);
  }
  return { sigScheme, pubkey: data.slice(off + 1, off + AUTHORITY_SLOT_SIZE) };
}
