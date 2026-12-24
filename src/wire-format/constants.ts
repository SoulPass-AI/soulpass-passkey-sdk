/** Mirrors of the program's constants; the program is the source of truth. */

import { isAllZero } from './_bytes';

export const WALLET_ACCOUNT_TAG = 0x57;
export const SESSION_ACCOUNT_TAG = 0x54;

export const MAX_AUTHORITIES = 16;
export const MAX_ALLOWED_PROGRAMS = 8;
export const MAX_CASH_MINTS = 5;
export const MAX_SLEEVE_MINTS = 16;
export const MAX_EPHEMERAL_SIGNERS = 4;
export const MAX_BALANCE_BOUNDS = 8;
export const MAX_INNER_INSTRUCTIONS = 64;

/** Furthest `max_slot` may sit past the current slot. */
export const MAX_SIGNATURE_TTL_SLOTS = 2_000n;

export const SESSION_FLAG_NET_EXPOSURE = 0x01;
export const SESSION_FLAGS_KNOWN = 0x01;

/** All-zero mint of the SOL budget. A typed array cannot be frozen: do not mutate it. */
export const NATIVE_SOL_MINT: Uint8Array = new Uint8Array(32);

/** A balance bound never names it: the program counts wSOL as SOL. */
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export function isNativeSolMint(mint: Uint8Array): boolean {
  return mint.length === 32 && isAllZero(mint);
}

export const AUTHORITY_PUBKEY_SIZE = 33;
export const AUTHORITY_SLOT_SIZE = 1 + AUTHORITY_PUBKEY_SIZE;
export const WALLET_HEADER_SIZE = 153;
export const SESSION_HEADER_SIZE = 112;
export const CASH_MINT_STATE_SIZE = 96;
export const SLEEVE_ENTRY_SIZE = 40;

export const WALLET_SEED = 'machine_wallet';
export const VAULT_SEED = 'machine_vault';
export const MAIN_VAULT_INDEX = 0;
export const SESSION_SEED = 'machine_session';
