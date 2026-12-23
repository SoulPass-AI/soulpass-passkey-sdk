/**
 * SIMD-0759 typed signers: the address at which an ML-DSA-44 key signs a v2
 * transaction, and the 33 bytes a MachineWallet authority slot holds for it.
 */

import { sha256 } from '@noble/hashes/sha2';
import { concatBytes } from './_bytes';
import { findProgramAddress } from './program-address';

/** SIMD-0759's number for ML-DSA-44: the first byte of its signer entry in a v2 transaction. */
export const ML_DSA_44_ENTRY = 1;
export const ML_DSA_44_PUBLIC_KEY_BYTES = 1312;
export const ML_DSA_44_SIGNATURE_BYTES = 2420;

const TYPED_SIGNER_SEED = new TextEncoder().encode('typed-signer');
/** Typed signers derive from the System Program, whose id is 32 zero bytes. */
const SYSTEM_PROGRAM_BYTES = new Uint8Array(32);

/** Every seed of the signer address but the bump. */
export function typedSignerSeeds(publicKey: Uint8Array): Uint8Array[] {
  return [TYPED_SIGNER_SEED, Uint8Array.of(ML_DSA_44_ENTRY), sha256(publicKey)];
}

/** What an `MlDsa44` authority slot stores for a key: `SHA-256(public key) ‖ canonical bump`. */
export function mlDsa44SlotKey(publicKey: Uint8Array): Uint8Array {
  const { bump } = findProgramAddress(typedSignerSeeds(publicKey), SYSTEM_PROGRAM_BYTES);
  return concatBytes([sha256(publicKey), Uint8Array.of(bump)]);
}
