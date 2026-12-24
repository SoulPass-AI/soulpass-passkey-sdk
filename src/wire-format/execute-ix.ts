/** Byte builders for MachineWallet instruction data; `keys` and `programId` are the caller's. */

import { MachineWalletDisc } from './disc';
import { MAX_INNER_INSTRUCTIONS } from './constants';
import {
  computeExecuteBoundedMessage,
  computeExecuteEphemeralMessage,
  computeExecuteMessage,
  encodeEphemeralBumps,
} from './operation-hash';
import { encodeBalanceBounds, type BalanceBound } from './balance-bounds';
import type { InnerInstruction } from './inner-hash';
import { accountFlags, computeInnerHash } from './inner-hash';
import { u16LE, u32LE, u64LE, concatBytes } from './_bytes';
import { deriveVaultPda, MACHINE_WALLET_PROGRAM_ID } from './pda';
import type { FundsNonceBound } from './authority-messages';
import type { VaultPdaKey } from '../types';
import { PublicKey } from '@solana/web3.js';

/**
 * Builds Execute, ExecuteWithEphemeralSigners (`ephemeralSignerBumps`, 1..=4) or ExecuteBounded (`bounds`, at most
 * 8); throws if given both. The list given to `remainingAccounts` must be appended to the ix keys in the same order.
 */
export function buildExecuteIxData(args: {
  maxSlot: bigint;
  vaultIndex: number;
  innerInstructions: ReadonlyArray<InnerInstruction>;
  remainingAccounts: ReadonlyArray<RemainingAccount>;
  /** 1..=4 bumps; the same ones must have fed `computeExecuteEphemeralMessage`. */
  ephemeralSignerBumps?: Uint8Array;
  /** The same bounds must have fed `computeExecuteBoundedMessage`. */
  bounds?: ReadonlyArray<BalanceBound>;
}): Uint8Array {
  return executeIxData(args, executeVariant(args));
}

interface ExecuteVariant {
  disc: number;
  operands: Uint8Array[];
  hash: (op: FundsNonceBound & { vaultIndex: number }, innerHash: Uint8Array) => Uint8Array;
}

function executeVariant(op: { ephemeralSignerBumps?: Uint8Array; bounds?: ReadonlyArray<BalanceBound> }): ExecuteVariant {
  const { ephemeralSignerBumps, bounds } = op;
  if (ephemeralSignerBumps !== undefined && bounds !== undefined) {
    throw new RangeError('an Execute carries ephemeral signer bumps or outcome bounds, not both');
  }
  if (ephemeralSignerBumps !== undefined) {
    return {
      disc: MachineWalletDisc.ExecuteWithEphemeralSigners,
      operands: [encodeEphemeralBumps(ephemeralSignerBumps)],
      hash: (o, innerHash) => computeExecuteEphemeralMessage({ ...o, ephemeralSignerBumps, innerHash }),
    };
  }
  if (bounds !== undefined) {
    return {
      disc: MachineWalletDisc.ExecuteBounded,
      operands: [encodeBalanceBounds(bounds)],
      hash: (o, innerHash) => computeExecuteBoundedMessage({ ...o, bounds, innerHash }),
    };
  }
  return { disc: MachineWalletDisc.Execute, operands: [], hash: (o, innerHash) => computeExecuteMessage({ ...o, innerHash }) };
}

function executeIxData(
  args: { maxSlot: bigint; vaultIndex: number; innerInstructions: ReadonlyArray<InnerInstruction>; remainingAccounts: ReadonlyArray<RemainingAccount> },
  variant: ExecuteVariant,
): Uint8Array {
  return concatBytes([
    Uint8Array.of(variant.disc),
    u64LE(args.maxSlot),
    u16LE(args.vaultIndex, 'vaultIndex'),
    ...variant.operands,
    encodeInnerInstructions(args.innerInstructions, args.remainingAccounts),
  ]);
}

export interface ExecuteOperation extends FundsNonceBound {
  vaultIndex: number;
  /** 1..=64 inner instructions, ephemeral-signer accounts already flagged `isEphemeralSigner`. */
  innerInstructions: ReadonlyArray<InnerInstruction>;
  /** 1..=4 bumps; omit for a plain Execute (empty throws). */
  ephemeralSignerBumps?: Uint8Array;
  /**
   * The vault's least net balance change per mint, checked on chain. Exclusive with `ephemeralSignerBumps`; an empty
   * list means no balance may fall.
   */
  bounds?: ReadonlyArray<BalanceBound>;
}

/**
 * The ix is `keys = [instructions_sysvar, wallet (w), fee_payer (s, w), vault (w), ...remainingAccounts (w per
 * entry)]` with `data`; only the fee payer is the caller's.
 */
export interface EncodedExecute {
  operationHash: Uint8Array;
  data: Uint8Array;
  wallet: PublicKey;
  vault: VaultPdaKey;
  remainingAccounts: RemainingAccount[];
}

/**
 * One operation value feeds both the signed message and the ix, so they cannot disagree; a disagreement is only
 * rejected on chain, after signing.
 */
export function encodeExecute(
  op: ExecuteOperation,
  programId: PublicKey = MACHINE_WALLET_PROGRAM_ID,
): EncodedExecute {
  const innerHash = computeInnerHash(op.innerInstructions);
  const remainingAccounts = encodeRemainingAccounts(op.innerInstructions);
  const variant = executeVariant(op);
  return {
    operationHash: variant.hash(op, innerHash),
    data: executeIxData({ ...op, remainingAccounts }, variant),
    wallet: op.walletPDA,
    vault: deriveVaultPda(op.walletPDA, op.vaultIndex, programId).address,
    remainingAccounts,
  };
}

export function encodeInnerInstructions(
  innerInstructions: ReadonlyArray<InnerInstruction>,
  remainingAccounts: ReadonlyArray<RemainingAccount>,
): Uint8Array {
  const count = innerInstructions.length;
  if (count < 1 || count > MAX_INNER_INSTRUCTIONS) {
    throw new RangeError(`innerInstructions must hold 1..=${MAX_INNER_INSTRUCTIONS} entries, got ${count}`);
  }
  const indexByPubkey = new Map<string, number>();
  for (let i = 0; i < remainingAccounts.length; i++) {
    indexByPubkey.set(remainingAccounts[i].pubkey.toBase58(), i);
  }

  const encodedParts: Uint8Array[] = [u32LE(innerInstructions.length)];
  for (const ix of innerInstructions) {
    const programIdBytes = new PublicKey(ix.programId).toBytes();

    const accountEntries = new Uint8Array(ix.accounts.length * 2);
    for (let i = 0; i < ix.accounts.length; i++) {
      const acc = ix.accounts[i];
      const idx = indexByPubkey.get(acc.pubkey);
      if (idx === undefined) {
        throw new Error(
          `Account ${acc.pubkey} not present in remainingAccounts — ` +
            `did the caller forget to pass programId / account through encodeRemainingAccounts?`,
        );
      }
      if (idx > 0xff) {
        throw new RangeError(
          `Account index ${idx} exceeds u8 — too many unique accounts in remainingAccounts`,
        );
      }
      accountEntries[i * 2] = idx;
      // The encoded flags must equal the hashed ones in computeInnerHash.
      accountEntries[i * 2 + 1] = accountFlags(acc);
    }

    encodedParts.push(programIdBytes);
    encodedParts.push(u16LE(ix.accounts.length));
    encodedParts.push(u16LE(ix.data.length));
    encodedParts.push(accountEntries);
    encodedParts.push(ix.data);
  }
  return concatBytes(encodedParts);
}

/** Append to the ix keys as `{ pubkey, isSigner: false, isWritable }`, in order. */
export interface RemainingAccount {
  pubkey: PublicKey;
  isWritable: boolean;
}

/**
 * Program ids come first, then accounts in first-seen order; `isWritable` is OR-ed across references. Order matters:
 * `data` refers to these by index.
 */
export function encodeRemainingAccounts(
  innerInstructions: ReadonlyArray<InnerInstruction>,
): RemainingAccount[] {
  const seen = new Map<string, number>();
  const out: RemainingAccount[] = [];

  const visit = (pubkeyStr: string, isWritable: boolean) => {
    const existing = seen.get(pubkeyStr);
    if (existing !== undefined) {
      if (isWritable) out[existing].isWritable = true;
      return;
    }
    seen.set(pubkeyStr, out.length);
    out.push({ pubkey: new PublicKey(pubkeyStr), isWritable });
  };

  for (const ix of innerInstructions) visit(ix.programId, false);
  for (const ix of innerInstructions) {
    for (const acc of ix.accounts) visit(acc.pubkey, acc.isWritable);
  }

  return out;
}
