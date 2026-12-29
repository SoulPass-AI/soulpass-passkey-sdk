/**
 * CreateSession: session-data hash, instruction data and the program's parameter checks. No @solana/web3.js
 * dependency.
 */

import { keccak_256 } from '@noble/hashes/sha3';
import { bytesEqual, concatBytes, requireByte, requireLength, u16LE, u64LE } from './_bytes';
import type { WalletAuthoritySlot } from './authority-slot';
import { MAX_ALLOWED_PROGRAMS, MAX_CASH_MINTS, SESSION_FLAGS_KNOWN, isNativeSolMint } from './constants';
import { MachineWalletDisc } from './disc';
import type { MachineWalletErrorName } from './errors';

export const CASH_MINT_POLICY_WIRE_LEN = 64;

/** Per-mint cash budget; the SOL budget uses {@link NATIVE_SOL_MINT} as its mint. */
export interface CashMintPolicy {
  mint: Uint8Array;
  perTxCap: bigint;
  periodCap: bigint;
  periodSlots: bigint;
  lifetimeCap: bigint;
}

/** `mint(32) || per_tx_cap || period_cap || period_slots || lifetime_cap` (u64 LE each). */
export function encodeCashMintPolicy(p: CashMintPolicy): Uint8Array {
  return concatBytes([
    requireLength(p.mint, 32, 'cash mint'),
    u64LE(p.perTxCap),
    u64LE(p.periodCap),
    u64LE(p.periodSlots),
    u64LE(p.lifetimeCap),
  ]);
}

export interface SessionParams {
  expirySlot: bigint;
  vaultIndex: number;
  /** 1..=8 distinct program ids, 32 bytes each. */
  allowedPrograms: ReadonlyArray<Uint8Array>;
  mandateHash: Uint8Array;
  /** Must be a current wallet authority and must itself sign; `pubkey` is the slot's 33 bytes. */
  creator: { sigScheme: number; pubkey: Uint8Array };
  flags: number;
  /** 1..=5 budgets with distinct mints, one of them for SOL. */
  cash: ReadonlyArray<CashMintPolicy>;
}

/** The program rejects a zero cap or period at CreateSession and on every account read. */
export function hasZeroCashCap(c: CashMintPolicy): boolean {
  return c.periodCap === 0n || c.lifetimeCap === 0n || c.periodSlots === 0n;
}

function chainError(name: MachineWalletErrorName, detail: string, tag?: string): Error {
  return new Error(`${name}${tag === undefined ? '' : `(${tag})`}: ${detail}`);
}

/**
 * Throws what the program would reject: `Error` messages start with the on-chain error name, wrong widths throw
 * `RangeError`. Expiry and whether the creator is an authority are not checked.
 */
export function validateSessionParams(p: SessionParams): void {
  requireLength(p.mandateHash, 32, 'mandateHash');
  requireByte(p.creator.sigScheme, 'creator.sigScheme');
  requireLength(p.creator.pubkey, 33, 'creator.pubkey');
  requireByte(p.flags, 'flags');
  u16LE(p.vaultIndex, 'vaultIndex');
  p.allowedPrograms.forEach((program, i) => requireLength(program, 32, `allowedPrograms[${i}]`));
  p.cash.forEach((c, i) => requireLength(c.mint, 32, `cash[${i}].mint`));

  const n = p.allowedPrograms.length;
  if (n === 0 || n > MAX_ALLOWED_PROGRAMS) {
    throw chainError('TooManyAllowedPrograms', `allowedPrograms must hold 1..=${MAX_ALLOWED_PROGRAMS} entries, got ${n}`);
  }
  if (p.cash.length > MAX_CASH_MINTS) {
    throw chainError('TooManyCashMints', `cash must hold at most ${MAX_CASH_MINTS} entries, got ${p.cash.length}`);
  }

  if ((p.flags & ~SESSION_FLAGS_KNOWN) !== 0) {
    throw chainError('InvalidSessionData', `unknown flag bits 0x${p.flags.toString(16)}`, 'flags');
  }
  p.allowedPrograms.forEach((program, i) => {
    if (p.allowedPrograms.slice(0, i).some((prev) => bytesEqual(prev, program))) {
      throw chainError('InvalidSessionData', `allowedPrograms[${i}] repeats an earlier entry`, 'allowedPrograms');
    }
  });

  p.cash.forEach((c, i) => {
    if (hasZeroCashCap(c)) {
      throw chainError('InvalidCashCap', `cash[${i}]: periodCap, lifetimeCap and periodSlots must be non-zero`);
    }
    if (p.cash.slice(0, i).some((prev) => bytesEqual(prev.mint, c.mint))) {
      throw chainError('DuplicateCashMint', `cash[${i}] repeats an earlier mint`);
    }
  });
  if (!p.cash.some((c) => isNativeSolMint(c.mint))) {
    throw chainError('SessionSolBudgetMissing', 'cash must include a NATIVE_SOL_MINT (all-zero) entry');
  }
}

function sessionFields(p: SessionParams): Uint8Array[] {
  validateSessionParams(p);
  return [
    u64LE(p.expirySlot),
    u16LE(p.vaultIndex),
    Uint8Array.of(p.allowedPrograms.length),
    ...p.allowedPrograms,
    p.mandateHash,
    Uint8Array.of(p.creator.sigScheme),
    p.creator.pubkey,
    Uint8Array.of(p.flags),
    Uint8Array.of(p.cash.length),
    ...p.cash.map(encodeCashMintPolicy),
  ];
}

/**
 * keccak256 of the session fields, what `computeCreateSessionMessage` binds. Validates first. Every operand must be
 * in it, or a relayer could swap one after signing. `sessionAuthority` is the session key's typed signer address.
 */
export function hashSessionData(p: SessionParams & { sessionAuthority: Uint8Array }): Uint8Array {
  return keccak_256(concatBytes([requireLength(p.sessionAuthority, 32, 'sessionAuthority'), ...sessionFields(p)]));
}

/**
 * `[4] || max_slot(u64 LE) || session key slot(34) || <sessionFields>`. The program derives the address from the slot,
 * so only an ML-DSA-44 key holds a session.
 */
export function buildCreateSessionIxData(args: SessionParams & { maxSlot: bigint; sessionKey: WalletAuthoritySlot }): Uint8Array {
  return concatBytes([
    Uint8Array.of(MachineWalletDisc.CreateSession),
    u64LE(args.maxSlot),
    requireByte(args.sessionKey.sigScheme, 'sessionKey.sigScheme'),
    requireLength(args.sessionKey.pubkey, 33, 'sessionKey.pubkey'),
    ...sessionFields(args),
  ]);
}
