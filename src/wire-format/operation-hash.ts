import { concatBytes, requireLength, u16LE } from './_bytes';
import { MAX_EPHEMERAL_SIGNERS } from './constants';
import { encodeBalanceBounds, type BalanceBound } from './balance-bounds';
import { hashWalletOp, MACHINE_WALLET_TAGS, type FundsNonceBound } from './authority-messages';

export const EXECUTE_TAG = new TextEncoder().encode(MACHINE_WALLET_TAGS.execute);

export const EXECUTE_EPHEMERAL_TAG = new TextEncoder().encode(
  MACHINE_WALLET_TAGS.executeEphemeral,
);

export const EXECUTE_BOUNDED_TAG = new TextEncoder().encode(MACHINE_WALLET_TAGS.executeBounded);

/** `innerHash` must come from {@link import('./inner-hash').computeInnerHash}, or the chain rejects. */
export function computeExecuteMessage(
  args: FundsNonceBound & { vaultIndex: number; innerHash: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    EXECUTE_TAG,
    args,
    args.fundsNonce,
    u16LE(args.vaultIndex, 'vaultIndex'),
    requireLength(args.innerHash, 32, 'innerHash'),
  );
}

/** Takes 1..=`MAX_EPHEMERAL_SIGNERS` (4) bumps, else `RangeError`. */
export function computeExecuteEphemeralMessage(
  args: FundsNonceBound & { vaultIndex: number; ephemeralSignerBumps: Uint8Array; innerHash: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    EXECUTE_EPHEMERAL_TAG,
    args,
    args.fundsNonce,
    u16LE(args.vaultIndex, 'vaultIndex'),
    encodeEphemeralBumps(args.ephemeralSignerBumps),
    requireLength(args.innerHash, 32, 'innerHash'),
  );
}

/** Throws `RangeError` outside 1..=4; omit the field for a plain Execute. */
export function encodeEphemeralBumps(bumps: Uint8Array): Uint8Array {
  const n = bumps.length;
  if (n < 1 || n > MAX_EPHEMERAL_SIGNERS) {
    throw new RangeError(`ephemeralSignerBumps must hold 1..=${MAX_EPHEMERAL_SIGNERS} bumps, got ${n}`);
  }
  return concatBytes([Uint8Array.of(n), bumps]);
}

export function computeExecuteBoundedMessage(
  args: FundsNonceBound & { vaultIndex: number; bounds: ReadonlyArray<BalanceBound>; innerHash: Uint8Array },
): Uint8Array {
  return hashWalletOp(
    EXECUTE_BOUNDED_TAG,
    args,
    args.fundsNonce,
    u16LE(args.vaultIndex, 'vaultIndex'),
    encodeBalanceBounds(args.bounds),
    requireLength(args.innerHash, 32, 'innerHash'),
  );
}
