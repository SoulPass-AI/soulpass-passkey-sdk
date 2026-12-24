import { PublicKey } from '@solana/web3.js';
import { keccak_256 } from '@noble/hashes/sha3';
import { MACHINE_WALLET_PROGRAM_ADDRESS } from '../protocol';
import { requireLength } from './_bytes';
import { AUTHORITY_PUBKEY_SIZE, SESSION_SEED, WALLET_SEED } from './constants';
import { deriveVaultAddress, findProgramAddress } from './program-address';
import type { StatePdaKey, VaultPdaKey } from '../types';

/** `K` is the brand the derivation proves. */
export interface ProgramAddress<K extends PublicKey = PublicKey> {
  address: K;
  bump: number;
}

const encoder = new TextEncoder();
const WALLET_SEED_BYTES = encoder.encode(WALLET_SEED);
const SESSION_SEED_BYTES = encoder.encode(SESSION_SEED);
export const MACHINE_WALLET_PROGRAM_ID = new PublicKey(MACHINE_WALLET_PROGRAM_ADDRESS);

/** `authority33` is the creating slot's 33-byte pubkey, without the sig_scheme byte. */
export function deriveWalletPda(
  authority33: Uint8Array,
  programId: PublicKey = MACHINE_WALLET_PROGRAM_ID,
): ProgramAddress<StatePdaKey> {
  const { address, bump } = findProgramAddress(
    [WALLET_SEED_BYTES, keccak_256(requireLength(authority33, AUTHORITY_PUBKEY_SIZE, 'deriveWalletPda: authority'))],
    programId.toBytes(),
  );
  return { address: new PublicKey(address) as StatePdaKey, bump };
}

/** The system-owned account holding vault `vaultIndex` (u16) funds. */
export function deriveVaultPda(
  wallet: PublicKey,
  vaultIndex: number,
  programId: PublicKey = MACHINE_WALLET_PROGRAM_ID,
): ProgramAddress<VaultPdaKey> {
  const { address, bump } = deriveVaultAddress(wallet.toBytes(), vaultIndex, programId.toBytes());
  return { address: new PublicKey(address) as VaultPdaKey, bump };
}

export function deriveSessionPda(
  wallet: PublicKey,
  sessionAuthority: Uint8Array,
  programId: PublicKey = MACHINE_WALLET_PROGRAM_ID,
): ProgramAddress {
  const { address, bump } = findProgramAddress(
    [SESSION_SEED_BYTES, wallet.toBytes(), requireLength(sessionAuthority, 32, 'deriveSessionPda: session authority')],
    programId.toBytes(),
  );
  return { address: new PublicKey(address), bump };
}
