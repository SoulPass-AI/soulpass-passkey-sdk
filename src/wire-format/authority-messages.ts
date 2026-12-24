/**
 * Message hashes for authority-signed operations other than Execute. Except CreateWallet they share the preamble
 * `wallet(32) || creation_slot_u64_le || counter_u64_le || max_slot_u64_le`; the counter differs per operation
 * (replay domain).
 */

import type { PublicKey } from '@solana/web3.js';
import { requireByte, requireLength, u16LE, u64LE } from './_bytes';
import { hashSignedMessage, type MachineWalletDeployment } from './signed-message';

const encoder = new TextEncoder();

export const MACHINE_WALLET_TAGS = {
  createWallet: 'machine_wallet_create_wallet_v1',
  execute: 'machine_wallet_execute_v1',
  executeEphemeral: 'machine_wallet_execute_ephemeral_v1',
  executeBounded: 'machine_wallet_execute_bounded_v1',
  advanceNonce: 'machine_wallet_advance_nonce_v1',
  createSession: 'machine_wallet_create_session_v1',
  revokeSession: 'machine_wallet_revoke_session_v1',
  ownerCloseSession: 'machine_wallet_owner_close_session_v1',
  addAuthority: 'machine_wallet_add_authority_v1',
  addAuthorityPop: 'machine_wallet_add_authority_pop_v1',
  removeSelf: 'machine_wallet_remove_self_v1',
  removeOther: 'machine_wallet_remove_other_v1',
  setThreshold: 'machine_wallet_set_threshold_v1',
  close: 'machine_wallet_close_v1',
  rotateRoot: 'machine_wallet_rotate_root_v1',
  proposeRecovery: 'machine_wallet_propose_recovery_v1',
  cancelRecovery: 'machine_wallet_cancel_recovery_v1',
  executeRecovery: 'machine_wallet_execute_recovery_v1',
  setRecoveryThreshold: 'machine_wallet_set_recovery_threshold_v1',
  bumpEpoch: 'machine_wallet_bump_epoch_v1',
} as const;

export type MachineWalletTag = (typeof MACHINE_WALLET_TAGS)[keyof typeof MACHINE_WALLET_TAGS];

export const CREATE_WALLET_TAG = encoder.encode(MACHINE_WALLET_TAGS.createWallet);
export const CLOSE_WALLET_TAG = encoder.encode(MACHINE_WALLET_TAGS.close);
export const ADVANCE_NONCE_TAG = encoder.encode(MACHINE_WALLET_TAGS.advanceNonce);
export const CREATE_SESSION_TAG = encoder.encode(MACHINE_WALLET_TAGS.createSession);
export const REVOKE_SESSION_TAG = encoder.encode(MACHINE_WALLET_TAGS.revokeSession);
export const OWNER_CLOSE_SESSION_TAG = encoder.encode(MACHINE_WALLET_TAGS.ownerCloseSession);
export const ADD_AUTHORITY_TAG = encoder.encode(MACHINE_WALLET_TAGS.addAuthority);
/** Signed by the key being added; a distinct tag keeps it from counting toward the existing owners' threshold. */
export const ADD_AUTHORITY_POP_TAG = encoder.encode(MACHINE_WALLET_TAGS.addAuthorityPop);
export const REMOVE_SELF_TAG = encoder.encode(MACHINE_WALLET_TAGS.removeSelf);
export const REMOVE_OTHER_TAG = encoder.encode(MACHINE_WALLET_TAGS.removeOther);
export const SET_THRESHOLD_TAG = encoder.encode(MACHINE_WALLET_TAGS.setThreshold);
export const ROTATE_ROOT_TAG = encoder.encode(MACHINE_WALLET_TAGS.rotateRoot);
export const PROPOSE_RECOVERY_TAG = encoder.encode(MACHINE_WALLET_TAGS.proposeRecovery);
export const CANCEL_RECOVERY_TAG = encoder.encode(MACHINE_WALLET_TAGS.cancelRecovery);
export const EXECUTE_RECOVERY_TAG = encoder.encode(MACHINE_WALLET_TAGS.executeRecovery);
export const SET_RECOVERY_THRESHOLD_TAG = encoder.encode(MACHINE_WALLET_TAGS.setRecoveryThreshold);
export const BUMP_EPOCH_TAG = encoder.encode(MACHINE_WALLET_TAGS.bumpEpoch);

export interface WalletMessageScope {
  walletPDA: PublicKey;
  creationSlot: bigint;
  maxSlot: bigint;
  deployment: MachineWalletDeployment;
}

export interface FundsNonceBound extends WalletMessageScope {
  fundsNonce: bigint;
}

export interface SessionNonceBound extends WalletMessageScope {
  sessionNonce: bigint;
}

export interface GovernanceNonceBound extends WalletMessageScope {
  governanceNonce: bigint;
}

/**
 * The target session's `createdSlot` goes in the counter position: a renewal keeps it, so a revoke signed earlier
 * still lands.
 */
export interface SessionIncarnationBound extends WalletMessageScope {
  sessionCreatedSlot: bigint;
}

/** `tag || wallet || creation_slot || counter || max_slot || operands`, hashed. */
export function hashWalletOp(
  tag: Uint8Array,
  scope: WalletMessageScope,
  counter: bigint,
  ...operands: Uint8Array[]
): Uint8Array {
  return hashSignedMessage({
    deployment: scope.deployment,
    tag,
    payloadParts: [
      scope.walletPDA.toBytes(),
      u64LE(scope.creationSlot),
      u64LE(counter),
      u64LE(scope.maxSlot),
      ...operands,
    ],
  });
}

/**
 * `wallet(32) || max_slot || sig_scheme(1) || authority(33)`. `sig_scheme` is signed because the wallet address is
 * the same under either scheme.
 */
export function computeCreateWalletMessage(args: {
  walletPDA: PublicKey;
  maxSlot: bigint;
  sigScheme: number;
  authority: Uint8Array;
  deployment: MachineWalletDeployment;
}): Uint8Array {
  return hashSignedMessage({
    deployment: args.deployment,
    tag: CREATE_WALLET_TAG,
    payloadParts: [
      args.walletPDA.toBytes(),
      u64LE(args.maxSlot),
      requireByte(args.sigScheme, 'sigScheme'),
      requireLength(args.authority, 33, 'authority'),
    ],
  });
}

/** Preamble `|| vault_index(u16 LE) || destination(32)`; drains that vault only. */
export function computeCloseWalletMessage(
  args: GovernanceNonceBound & { vaultIndex: number; destination: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    CLOSE_WALLET_TAG,
    args,
    args.governanceNonce,
    u16LE(args.vaultIndex, 'vaultIndex'),
    requireLength(args.destination, 32, 'destination'),
  );
}

export function computeAdvanceNonceMessage(args: FundsNonceBound): Uint8Array {
  return hashWalletOp(ADVANCE_NONCE_TAG, args, args.fundsNonce);
}

/**
 * Preamble (funds nonce N) `|| session_nonce(8) || prior_generation(8) || session_data_hash(32)`. `priorGeneration`
 * is the `generation` of the live session being renewed, or `0n` when creating.
 */
export function computeCreateSessionMessage(
  args: FundsNonceBound & { sessionNonce: bigint; priorGeneration: bigint; sessionDataHash: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    CREATE_SESSION_TAG,
    args,
    args.fundsNonce,
    u64LE(args.sessionNonce),
    u64LE(args.priorGeneration),
    requireLength(args.sessionDataHash, 32, 'sessionDataHash'),
  );
}

/**
 * Preamble with the session's `created_slot` as counter `|| session_authority(32)`. Consumes no counter, so
 * revocations can be pre-signed.
 */
export function computeRevokeSessionMessage(
  args: SessionIncarnationBound & { sessionAuthority: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    REVOKE_SESSION_TAG,
    args,
    args.sessionCreatedSlot,
    requireLength(args.sessionAuthority, 32, 'sessionAuthority'),
  );
}

/** Preamble `|| session_authority(32)`; the rent goes back to the session's recorded `rent_payer`. */
export function computeOwnerCloseSessionMessage(
  args: FundsNonceBound & { sessionAuthority: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    OWNER_CLOSE_SESSION_TAG,
    args,
    args.fundsNonce,
    requireLength(args.sessionAuthority, 32, 'sessionAuthority'),
  );
}

/** The existing owners' approval: preamble `|| new_sig_scheme(1) || new_pubkey(33) || new_threshold(1)`. */
export function computeAddAuthorityMessage(
  args: GovernanceNonceBound & {
    newSigScheme: number;
    newPubkey: Uint8Array;
    newThreshold: number;
  },
): Uint8Array {
  return hashWalletOp(
    ADD_AUTHORITY_TAG,
    args,
    args.governanceNonce,
    requireByte(args.newSigScheme, 'newSigScheme'),
    requireLength(args.newPubkey, 33, 'newPubkey'),
    requireByte(args.newThreshold, 'newThreshold'),
  );
}

/**
 * Proof of possession by the key being added: preamble `|| new_sig_scheme(1) || new_pubkey(33)`. Without it an unheld
 * key could be added and the old one removed, losing the wallet.
 */
export function computeAddAuthorityPopMessage(
  args: GovernanceNonceBound & { newSigScheme: number; newPubkey: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    ADD_AUTHORITY_POP_TAG,
    args,
    args.governanceNonce,
    requireByte(args.newSigScheme, 'newSigScheme'),
    requireLength(args.newPubkey, 33, 'newPubkey'),
  );
}

export interface AuthorityKeyOperand {
  sigScheme: number;
  pubkey: Uint8Array;
}

function keyOperand(args: AuthorityKeyOperand): Uint8Array[] {
  return [requireByte(args.sigScheme, 'sigScheme'), requireLength(args.pubkey, 33, 'pubkey')];
}

/** Preamble `|| sig_scheme(1) || pubkey(33) || new_threshold(1)`. The key named signs, plus the usual threshold. */
export function computeRemoveSelfMessage(
  args: GovernanceNonceBound & AuthorityKeyOperand & { newThreshold: number },
): Uint8Array {
  return hashWalletOp(
    REMOVE_SELF_TAG,
    args,
    args.governanceNonce,
    ...keyOperand(args),
    requireByte(args.newThreshold, 'newThreshold'),
  );
}

/** Root AND threshold; same payload as self-removal under a distinct tag. */
export function computeRemoveOtherMessage(
  args: GovernanceNonceBound & AuthorityKeyOperand & { newThreshold: number },
): Uint8Array {
  return hashWalletOp(
    REMOVE_OTHER_TAG,
    args,
    args.governanceNonce,
    ...keyOperand(args),
    requireByte(args.newThreshold, 'newThreshold'),
  );
}

export function computeSetThresholdMessage(
  args: GovernanceNonceBound & { newThreshold: number },
): Uint8Array {
  return hashWalletOp(SET_THRESHOLD_TAG, args, args.governanceNonce, requireByte(args.newThreshold, 'newThreshold'));
}

/**
 * Preamble `|| sig_scheme(1) || pubkey(33)` naming the new root, already an authority. Signed by the current root.
 */
export function computeRotateRootMessage(
  args: GovernanceNonceBound & AuthorityKeyOperand,
): Uint8Array {
  return hashWalletOp(ROTATE_ROOT_TAG, args, args.governanceNonce, ...keyOperand(args));
}

/**
 * Preamble `|| sig_scheme(1) || pubkey(33)` naming an existing authority as next root. Fails with 77 while a proposal
 * is pending: show it, never retry.
 */
export function computeProposeRecoveryMessage(
  args: GovernanceNonceBound & AuthorityKeyOperand,
): Uint8Array {
  return hashWalletOp(PROPOSE_RECOVERY_TAG, args, args.governanceNonce, ...keyOperand(args));
}

/** Same payload as ProposeRecovery, signed by the pending root after the delay. */
export function computeExecuteRecoveryMessage(
  args: GovernanceNonceBound & AuthorityKeyOperand,
): Uint8Array {
  return hashWalletOp(EXECUTE_RECOVERY_TAG, args, args.governanceNonce, ...keyOperand(args));
}

/**
 * Root veto: the pending proposal's `recoveryEta` as counter `|| sig_scheme(1) || pubkey(33)` of `pendingRoot`. Binds
 * no nonce, so AdvanceNonce cannot starve the veto.
 */
export function computeCancelRecoveryMessage(
  args: WalletMessageScope & { etaSlot: bigint } & AuthorityKeyOperand,
): Uint8Array {
  return hashWalletOp(CANCEL_RECOVERY_TAG, args, args.etaSlot, ...keyOperand(args));
}

/** Bare preamble over the session nonce. Any single authority may sign: it only invalidates sessions. */
export function computeBumpEpochMessage(args: SessionNonceBound): Uint8Array {
  return hashWalletOp(BUMP_EPOCH_TAG, args, args.sessionNonce);
}

/** Root AND threshold: preamble `|| recovery_threshold(1)`; `0` follows the spending threshold. */
export function computeSetRecoveryThresholdMessage(
  args: GovernanceNonceBound & { recoveryThreshold: number },
): Uint8Array {
  return hashWalletOp(
    SET_RECOVERY_THRESHOLD_TAG,
    args,
    args.governanceNonce,
    requireByte(args.recoveryThreshold, 'recoveryThreshold'),
  );
}
