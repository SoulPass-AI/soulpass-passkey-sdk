/** Reader for the SessionState account and the liveness check `SessionExecute` enforces. */

import {
  AUTHORITY_SLOT_SIZE,
  CASH_MINT_STATE_SIZE,
  MAX_ALLOWED_PROGRAMS,
  MAX_CASH_MINTS,
  MAX_SLEEVE_MINTS,
  isNativeSolMint,
  SESSION_ACCOUNT_TAG,
  SESSION_FLAG_NET_EXPOSURE,
  SESSION_FLAGS_KNOWN,
  SESSION_HEADER_SIZE,
  SLEEVE_ENTRY_SIZE,
} from './constants';
import { bytesEqual, isAllZero } from './_bytes';
import { hasZeroCashCap, type CashMintPolicy } from './session';
import { readKnownSlot, type WalletAuthoritySlot } from './authority-slot';
import type { MachineWalletState } from '../wallet-state';

/**
 * `spentInPeriod` / `lifetimeSpent` are outstanding principal. On a NET_EXPOSURE session inflows repay it and the
 * surplus becomes `cashCredit`, spent first; a renewal may leave spent above a lowered cap.
 */
export interface CashMintState extends CashMintPolicy {
  periodStartSlot: bigint;
  spentInPeriod: bigint;
  lifetimeSpent: bigint;
  /** Proceeds beyond outstanding principal, ≤ `lifetimeCap`. */
  cashCredit: bigint;
}

export interface SleeveEntry {
  mint: Uint8Array;
  amount: bigint;
}

export interface SessionState {
  bump: number;
  wallet: Uint8Array;
  authority: Uint8Array;
  createdSlot: bigint;
  generation: bigint;
  vaultIndex: number;
  /** Last slot at which the program accepts the session. */
  expirySlot: bigint;
  revoked: boolean;
  walletCreationSlot: bigint;
  authorityEpoch: bigint;
  flags: number;
  allowedPrograms: Uint8Array[];
  mandateHash: Uint8Array;
  creator: WalletAuthoritySlot;
  rentPayer: Uint8Array;
  /** 1..=5 budgets; exactly one under {@link NATIVE_SOL_MINT}. */
  cash: CashMintState[];
  sleeve: SleeveEntry[];
}

const OFFSET = {
  TAG: 0,
  BUMP: 1,
  WALLET: 2,
  AUTHORITY: 34,
  CREATED_SLOT: 66,
  EXPIRY_SLOT: 74,
  REVOKED: 82,
  WALLET_CREATION_SLOT: 83,
  AUTHORITY_EPOCH: 91,
  FLAGS: 99,
  ALLOWED_PROGRAMS_COUNT: 100,
  GENERATION: 101,
  VAULT_INDEX: 109,
} as const;

const BUDGET = {
  MANDATE: 0,
  CREATOR: 32,
  RENT_PAYER: 32 + AUTHORITY_SLOT_SIZE,
  CASH_COUNT: 32 + AUTHORITY_SLOT_SIZE + 32,
  CASH: 32 + AUTHORITY_SLOT_SIZE + 32 + 1,
} as const;

const budgetOffset = (programCount: number): number => SESSION_HEADER_SIZE + programCount * 32;

/** Exact account length: `852 + 32P + 96C`. */
export function sessionAccountSize(programCount: number, cashCount: number): number {
  if (!Number.isInteger(programCount) || programCount < 0 || programCount > MAX_ALLOWED_PROGRAMS) {
    throw new RangeError(`sessionAccountSize: programCount must be 0..=${MAX_ALLOWED_PROGRAMS}, got ${programCount}`);
  }
  if (!Number.isInteger(cashCount) || cashCount < 0 || cashCount > MAX_CASH_MINTS) {
    throw new RangeError(`sessionAccountSize: cashCount must be 0..=${MAX_CASH_MINTS}, got ${cashCount}`);
  }
  return (
    budgetOffset(programCount) +
    BUDGET.CASH +
    cashCount * CASH_MINT_STATE_SIZE +
    1 +
    MAX_SLEEVE_MINTS * SLEEVE_ENTRY_SIZE
  );
}

/** Rejects, by throwing, whatever the program's deserializer rejects. Byte arrays in the result are copies. */
export function parseSessionState(data: Uint8Array): SessionState {
  if (data.length < SESSION_HEADER_SIZE) {
    throw new Error(`SessionState account too small: ${data.length} < ${SESSION_HEADER_SIZE}`);
  }
  const tag = data[OFFSET.TAG];
  if (tag !== SESSION_ACCOUNT_TAG) {
    throw new Error(`Unsupported SessionState account tag ${tag}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (off: number): bigint => view.getBigUint64(off, true);

  const flags = data[OFFSET.FLAGS];
  if ((flags & ~SESSION_FLAGS_KNOWN) !== 0) {
    throw new Error(`SessionState has unknown flags bits: 0x${flags.toString(16)}`);
  }
  const programCount = data[OFFSET.ALLOWED_PROGRAMS_COUNT];
  if (programCount === 0 || programCount > MAX_ALLOWED_PROGRAMS) {
    throw new Error(`Invalid allowed_programs_count: ${programCount} (expected 1..=${MAX_ALLOWED_PROGRAMS})`);
  }

  const base = budgetOffset(programCount);
  const cashCountOff = base + BUDGET.CASH_COUNT;
  if (data.length <= cashCountOff) {
    throw new Error(`SessionState account too small: ${data.length} cannot hold ${programCount} programs`);
  }
  const cashCount = data[cashCountOff];
  if (cashCount > MAX_CASH_MINTS) {
    throw new Error(`Invalid cash_count: ${cashCount} (expected 0..=${MAX_CASH_MINTS})`);
  }
  const expected = sessionAccountSize(programCount, cashCount);
  if (data.length !== expected) {
    const what = data.length < expected ? 'too small' : 'has trailing bytes';
    throw new Error(
      `SessionState account ${what}: ${data.length} != ${expected} for ${programCount} programs, ${cashCount} cash entries`,
    );
  }

  const wallet = data.slice(OFFSET.WALLET, OFFSET.WALLET + 32);
  const authority = data.slice(OFFSET.AUTHORITY, OFFSET.AUTHORITY + 32);
  const createdSlot = u64(OFFSET.CREATED_SLOT);
  const expirySlot = u64(OFFSET.EXPIRY_SLOT);
  if (isAllZero(wallet)) throw new Error('SessionState wallet is all zero');
  if (isAllZero(authority)) throw new Error('SessionState authority is all zero');
  if (createdSlot > expirySlot) {
    throw new Error(`SessionState created_slot ${createdSlot} > expiry_slot ${expirySlot}`);
  }

  const allowedPrograms: Uint8Array[] = [];
  for (let i = 0; i < programCount; i++) {
    const start = SESSION_HEADER_SIZE + i * 32;
    const program = data.slice(start, start + 32);
    if (allowedPrograms.some((prev) => bytesEqual(prev, program))) {
      throw new Error(`SessionState allowed program ${i} repeats an earlier entry`);
    }
    allowedPrograms.push(program);
  }

  const creator = readKnownSlot(data, base + BUDGET.CREATOR, 'creator');

  const netExposure = (flags & SESSION_FLAG_NET_EXPOSURE) !== 0;
  const cash: CashMintState[] = [];
  for (let i = 0; i < cashCount; i++) {
    const o = base + BUDGET.CASH + i * CASH_MINT_STATE_SIZE;
    const e: CashMintState = {
      mint: data.slice(o, o + 32),
      perTxCap: u64(o + 32),
      periodCap: u64(o + 40),
      periodSlots: u64(o + 48),
      periodStartSlot: u64(o + 56),
      spentInPeriod: u64(o + 64),
      lifetimeCap: u64(o + 72),
      lifetimeSpent: u64(o + 80),
      cashCredit: u64(o + 88),
    };
    if (
      hasZeroCashCap(e) ||
      (e.cashCredit > 0n && e.lifetimeSpent > 0n) ||
      e.cashCredit > e.lifetimeCap ||
      (!netExposure &&
        (e.spentInPeriod > e.periodCap || e.lifetimeSpent > e.lifetimeCap || e.cashCredit !== 0n))
    ) {
      throw new Error(`SessionState cash[${i}] breaks a policy invariant`);
    }
    if (cash.some((prev) => bytesEqual(prev.mint, e.mint))) {
      throw new Error(`SessionState cash[${i}] repeats an earlier mint`);
    }
    cash.push(e);
  }
  if (!cash.some((c) => isNativeSolMint(c.mint))) {
    throw new Error('SessionState has no SOL budget (NATIVE_SOL_MINT entry)');
  }

  const sleeveCountOff = base + BUDGET.CASH + cashCount * CASH_MINT_STATE_SIZE;
  const sleeveCount = data[sleeveCountOff];
  if (sleeveCount > MAX_SLEEVE_MINTS) {
    throw new Error(`Invalid sleeve_count: ${sleeveCount} (expected 0..=${MAX_SLEEVE_MINTS})`);
  }
  const sleeve: SleeveEntry[] = [];
  for (let i = 0; i < sleeveCount; i++) {
    const o = sleeveCountOff + 1 + i * SLEEVE_ENTRY_SIZE;
    const mint = data.slice(o, o + 32);
    if (cash.some((c) => bytesEqual(c.mint, mint))) {
      throw new Error(`SessionState sleeve[${i}] is also a cash mint`);
    }
    if (sleeve.some((prev) => bytesEqual(prev.mint, mint))) {
      throw new Error(`SessionState sleeve[${i}] repeats an earlier mint`);
    }
    sleeve.push({ mint, amount: u64(o + 32) });
  }

  const rentPayerOff = base + BUDGET.RENT_PAYER;
  return {
    bump: data[OFFSET.BUMP],
    wallet,
    authority,
    createdSlot,
    generation: u64(OFFSET.GENERATION),
    vaultIndex: view.getUint16(OFFSET.VAULT_INDEX, true),
    expirySlot,
    revoked: data[OFFSET.REVOKED] !== 0,
    walletCreationSlot: u64(OFFSET.WALLET_CREATION_SLOT),
    authorityEpoch: u64(OFFSET.AUTHORITY_EPOCH),
    flags,
    allowedPrograms,
    mandateHash: data.slice(base + BUDGET.MANDATE, base + BUDGET.MANDATE + 32),
    creator,
    rentPayer: data.slice(rentPayerOff, rentPayerOff + 32),
    cash,
    sleeve,
  };
}

/**
 * Whether `SessionExecute` would accept the session now. The caller must pass the wallet named by `session.wallet`;
 * the pairing is not checked.
 */
export function isSessionLive(s: SessionState, wallet: MachineWalletState, currentSlot: bigint): boolean {
  return (
    !s.revoked &&
    currentSlot <= s.expirySlot &&
    s.walletCreationSlot === wallet.creationSlot &&
    s.authorityEpoch === wallet.authorityEpoch
  );
}
