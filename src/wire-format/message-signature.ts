/**
 * `sig_scheme(1) = MlDsa44 ‖ wallet PDA(32) ‖ public key(1312) ‖ signature(2420)`. Signed over
 * `domainSeparate(origin, message)` with an empty ML-DSA context; transactions use the signer address as context, so
 * neither can pass for the other.
 */

import { concatBytes, requireLength } from './_bytes';
import { SigScheme } from './authority-slot';
import { ML_DSA_44_PUBLIC_KEY_BYTES, ML_DSA_44_SIGNATURE_BYTES } from './typed-signer';

const WALLET_BYTES = 32;
export const MESSAGE_SIGNATURE_BYTES = 1 + WALLET_BYTES + ML_DSA_44_PUBLIC_KEY_BYTES + ML_DSA_44_SIGNATURE_BYTES;

export interface MessageSignature {
  wallet: Uint8Array;
  publicKey: Uint8Array;
  signature: Uint8Array;
}

export function encodeMessageSignature({ wallet, publicKey, signature }: MessageSignature): Uint8Array {
  return concatBytes([
    Uint8Array.of(SigScheme.MlDsa44),
    requireLength(wallet, WALLET_BYTES, 'encodeMessageSignature: wallet'),
    requireLength(publicKey, ML_DSA_44_PUBLIC_KEY_BYTES, 'encodeMessageSignature: publicKey'),
    requireLength(signature, ML_DSA_44_SIGNATURE_BYTES, 'encodeMessageSignature: signature'),
  ]);
}

/** `null` when the bytes are not this format. */
export function decodeMessageSignature(bytes: Uint8Array): MessageSignature | null {
  if (bytes.length !== MESSAGE_SIGNATURE_BYTES || bytes[0] !== SigScheme.MlDsa44) return null;
  const keyAt = 1 + WALLET_BYTES;
  const signatureAt = keyAt + ML_DSA_44_PUBLIC_KEY_BYTES;
  return {
    wallet: bytes.slice(1, keyAt),
    publicKey: bytes.slice(keyAt, signatureAt),
    signature: bytes.slice(signatureAt),
  };
}
