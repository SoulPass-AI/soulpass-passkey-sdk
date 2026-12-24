/** `find_program_address` on raw bytes, without `@solana/web3.js`, which is an optional peer. */

import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';
import { MACHINE_WALLET_PROGRAM_ADDRESS } from '../protocol';
import { concatBytes, u16LE } from './_bytes';
import { base58ToPubkeyBytes } from './base58';
import { VAULT_SEED } from './constants';

export const MACHINE_WALLET_PROGRAM_BYTES = base58ToPubkeyBytes(MACHINE_WALLET_PROGRAM_ADDRESS);
const VAULT_SEED_BYTES = new TextEncoder().encode(VAULT_SEED);
const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress');
const MAX_SEEDS = 16;
const MAX_SEED_LENGTH = 32;

/** The canonical (highest) off-curve bump; throws on seeds the runtime rejects. */
export function findProgramAddress(
  seeds: ReadonlyArray<Uint8Array>,
  programId: Uint8Array,
): { address: Uint8Array; bump: number } {
  if (seeds.length >= MAX_SEEDS || seeds.some((seed) => seed.length > MAX_SEED_LENGTH)) {
    throw new RangeError(`findProgramAddress: at most ${MAX_SEEDS - 1} seeds of ≤ ${MAX_SEED_LENGTH} bytes`);
  }
  for (let bump = 255; bump >= 0; bump--) {
    const address = sha256(concatBytes([...seeds, Uint8Array.of(bump), programId, PDA_MARKER]));
    if (!isOnCurve(address)) return { address, bump };
  }
  throw new Error('findProgramAddress: no off-curve bump for these seeds');
}

export function deriveVaultAddress(
  wallet: Uint8Array,
  vaultIndex: number,
  programId: Uint8Array = MACHINE_WALLET_PROGRAM_BYTES,
): { address: Uint8Array; bump: number } {
  return findProgramAddress([VAULT_SEED_BYTES, wallet, u16LE(vaultIndex, 'deriveVaultPda: vaultIndex')], programId);
}

function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}
