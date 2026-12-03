/**
 * Solana `find_program_address` on raw bytes — the one PDA derivation in the
 * SDK. `pda.ts` and `ephemeral-signers.ts` wrap it in `PublicKey`; the core
 * wallet calls it directly, because `@solana/web3.js` is an optional peer.
 */

import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';
import { MACHINE_WALLET_PROGRAM_ADDRESS } from '../protocol';
import { concatBytes, u16LE } from './_bytes';
import { base58ToPubkeyBytes } from './base58';
import { VAULT_SEED } from './constants';

/** The deployed program id, as raw bytes. */
export const MACHINE_WALLET_PROGRAM_BYTES = base58ToPubkeyBytes(MACHINE_WALLET_PROGRAM_ADDRESS);
const VAULT_SEED_BYTES = new TextEncoder().encode(VAULT_SEED);
const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress');
const MAX_SEEDS = 16;
const MAX_SEED_LENGTH = 32;

/**
 * The canonical PDA: the highest bump (255 down) whose
 * `sha256(seeds ‖ bump ‖ programId ‖ "ProgramDerivedAddress")` is not an
 * ed25519 point. Throws on seeds the runtime rejects.
 */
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

/**
 * Vault `vaultIndex` (u16) of a wallet PDA, mirroring `processor::derive_vault`:
 * `[VAULT_SEED, wallet, vault_index_u16_le]`.
 */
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
