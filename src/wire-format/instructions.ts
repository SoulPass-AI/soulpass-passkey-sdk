/**
 * Data builders and account orders for MachineWallet instructions; `keys` and `programId` are the caller's. In the
 * `*_ACCOUNTS` tables `(w)` is writable, `(s)` signer.
 */

import { concatBytes, requireByte, requireLength, u64LE } from './_bytes';
import { MachineWalletDisc } from './disc';
import { encodeBalanceBounds, type BalanceBound } from './balance-bounds';
import { encodeInnerInstructions, type RemainingAccount } from './execute-ix';
import type { InnerInstruction } from './inner-hash';
import type { AuthorityKeyOperand } from './authority-messages';

const disc = (d: number): Uint8Array => Uint8Array.of(d);

function maxSlotOnly(d: number, maxSlot: bigint): Uint8Array {
  return concatBytes([disc(d), u64LE(maxSlot)]);
}

function maxSlotKey(d: number, maxSlot: bigint, sigScheme: number, pubkey: Uint8Array, label: string): Uint8Array {
  return concatBytes([
    disc(d),
    u64LE(maxSlot),
    requireByte(sigScheme, `${label} sigScheme`),
    requireLength(pubkey, 33, `${label} pubkey`),
  ]);
}

function discGeneration(d: number, generation: bigint): Uint8Array {
  return concatBytes([disc(d), u64LE(generation)]);
}

function keyThresholdMaxSlot(
  d: number,
  sigScheme: number,
  pubkey: Uint8Array,
  newThreshold: number,
  maxSlot: bigint,
): Uint8Array {
  return concatBytes([
    disc(d),
    requireByte(sigScheme, 'sigScheme'),
    requireLength(pubkey, 33, 'pubkey'),
    requireByte(newThreshold, 'newThreshold'),
    u64LE(maxSlot),
  ]);
}

/** Shared prefix of the authority-governed instructions, except RevokeSession. */
export const GOVERNED_ACCOUNTS = ['instructions_sysvar', 'wallet (w)', 'fee_payer (s)'] as const;
export const ADD_AUTHORITY_ACCOUNTS = [...GOVERNED_ACCOUNTS, 'system_program'] as const;
export const REMOVE_AUTHORITY_ACCOUNTS = [...GOVERNED_ACCOUNTS, 'system_program'] as const;
/** The wallet is read-only, so revocations never race grants, spends or governance. */
export const REVOKE_SESSION_ACCOUNTS = ['instructions_sysvar', 'wallet', 'fee_payer (s)', 'session (w)'] as const;
export const CREATE_WALLET_ACCOUNTS = ['instructions_sysvar', 'payer (s)', 'wallet (w)', 'system_program'] as const;
/**
 * `vault` is vault `vaultIndex` of the ix data; the remaining accounts follow in the order their `index` bytes name
 * them.
 */
export const EXECUTE_ACCOUNTS = [...GOVERNED_ACCOUNTS, 'vault (w)', '…remaining'] as const;
/** `authority` is the session key; `vault` must be vault `SessionState.vaultIndex`. */
export const SESSION_EXECUTE_ACCOUNTS = ['session (w)', 'wallet', 'authority (s)', 'vault (w)', '…remaining'] as const;

export function buildCreateWalletIxData(args: {
  maxSlot: bigint;
  sigScheme: number;
  authority: Uint8Array;
}): Uint8Array {
  return maxSlotKey(MachineWalletDisc.CreateWallet, args.maxSlot, args.sigScheme, args.authority, 'authority');
}

/**
 * `generation` must equal `SessionState.generation`; on mismatch (76) never refresh it and re-sign the old intent. A
 * mint not named in `bounds` may not fall: no bounds, no spending. Pass the same `remainingAccounts` as the ix keys
 * tail.
 */
export function buildSessionExecuteIxData(args: {
  generation: bigint;
  bounds: ReadonlyArray<BalanceBound>;
  innerInstructions: ReadonlyArray<InnerInstruction>;
  remainingAccounts: ReadonlyArray<RemainingAccount>;
}): Uint8Array {
  return concatBytes([
    disc(MachineWalletDisc.SessionExecute),
    u64LE(args.generation),
    encodeBalanceBounds(args.bounds),
    encodeInnerInstructions(args.innerInstructions, args.remainingAccounts),
  ]);
}

export function buildRevokeSessionIxData(args: { maxSlot: bigint; sessionAuthority: Uint8Array }): Uint8Array {
  return concatBytes([disc(MachineWalletDisc.RevokeSession), u64LE(args.maxSlot), requireLength(args.sessionAuthority, 32, 'sessionAuthority')]);
}

export function buildSelfRevokeSessionIxData(generation: bigint): Uint8Array {
  return discGeneration(MachineWalletDisc.SelfRevokeSession, generation);
}

export function buildCloseSessionIxData(generation: bigint): Uint8Array {
  return discGeneration(MachineWalletDisc.CloseSession, generation);
}

/**
 * `newThreshold` (0 or the current threshold, both "unchanged"; default 0) must equal the one the owners signed in
 * `computeAddAuthorityMessage`.
 */
export function buildAddAuthorityIxData(args: {
  newSigScheme: number;
  newPubkey: Uint8Array;
  maxSlot: bigint;
  newThreshold?: number;
}): Uint8Array {
  return keyThresholdMaxSlot(
    MachineWalletDisc.AddAuthority,
    args.newSigScheme,
    args.newPubkey,
    args.newThreshold ?? 0,
    args.maxSlot,
  );
}

export function buildRemoveAuthorityIxData(
  args: AuthorityKeyOperand & { newThreshold: number; maxSlot: bigint },
): Uint8Array {
  return keyThresholdMaxSlot(
    MachineWalletDisc.RemoveAuthority,
    args.sigScheme,
    args.pubkey,
    args.newThreshold,
    args.maxSlot,
  );
}

/** The new root must already be an authority; signed by the current root. */
export function buildRotateRootIxData(args: AuthorityKeyOperand & { maxSlot: bigint }): Uint8Array {
  return maxSlotKey(MachineWalletDisc.RotateRoot, args.maxSlot, args.sigScheme, args.pubkey, 'new root');
}

export function buildProposeRecoveryIxData(args: AuthorityKeyOperand & { maxSlot: bigint }): Uint8Array {
  return maxSlotKey(MachineWalletDisc.ProposeRecovery, args.maxSlot, args.sigScheme, args.pubkey, 'proposed root');
}

export function buildCancelRecoveryIxData(args: { maxSlot: bigint }): Uint8Array {
  return maxSlotOnly(MachineWalletDisc.CancelRecovery, args.maxSlot);
}

export function buildExecuteRecoveryIxData(args: { maxSlot: bigint }): Uint8Array {
  return maxSlotOnly(MachineWalletDisc.ExecuteRecovery, args.maxSlot);
}

export function buildBumpEpochIxData(args: { maxSlot: bigint }): Uint8Array {
  return maxSlotOnly(MachineWalletDisc.BumpEpoch, args.maxSlot);
}

/** Threshold comes before `max_slot`. */
export function buildSetRecoveryThresholdIxData(args: { recoveryThreshold: number; maxSlot: bigint }): Uint8Array {
  return concatBytes([
    disc(MachineWalletDisc.SetRecoveryThreshold),
    requireByte(args.recoveryThreshold, 'recoveryThreshold'),
    u64LE(args.maxSlot),
  ]);
}
