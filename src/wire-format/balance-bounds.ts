import { PublicKey } from '@solana/web3.js';
import { bytesEqual, concatBytes, requireLength, u64LE } from './_bytes';
import { MAX_BALANCE_BOUNDS, NATIVE_SOL_MINT, WSOL_MINT } from './constants';

export const BalanceBoundKind = {
  MaxOut: 0,
  MinIn: 1,
} as const;

/**
 * `mint` is 32 bytes; SOL is {@link NATIVE_SOL_MINT} and covers wrapped SOL, so a bound naming the wSOL mint matches
 * nothing. A mint with no bound may not fall.
 */
export interface BalanceBound {
  mint: Uint8Array;
  kind: (typeof BalanceBoundKind)[keyof typeof BalanceBoundKind];
  amount: bigint;
}

/** Throws `RangeError` for what the program's decoder rejects. */
export function encodeBalanceBounds(bounds: ReadonlyArray<BalanceBound>): Uint8Array {
  validateBalanceBounds(bounds);
  return concatBytes([Uint8Array.of(bounds.length), ...bounds.flatMap((b) => [b.mint, Uint8Array.of(b.kind), u64LE(b.amount)])]);
}

export function validateBalanceBounds(bounds: ReadonlyArray<BalanceBound>): void {
  if (bounds.length > MAX_BALANCE_BOUNDS) {
    throw new RangeError(`bounds must hold at most ${MAX_BALANCE_BOUNDS} entries, got ${bounds.length}`);
  }
  bounds.forEach((b, i) => {
    requireLength(b.mint, 32, `bounds[${i}].mint`);
    if (b.kind !== BalanceBoundKind.MaxOut && b.kind !== BalanceBoundKind.MinIn) {
      throw new RangeError(`bounds[${i}].kind must be 0 or 1, got ${String(b.kind)}`);
    }
    if (bounds.slice(0, i).some((prior) => bytesEqual(prior.mint, b.mint))) {
      throw new RangeError(`bounds[${i}] names a mint already bounded`);
    }
  });
}

/** SOL and wSOL map to the SOL mint (a copy: `NATIVE_SOL_MINT` is shared). */
function boundMint(mint: string): Uint8Array {
  return mint === WSOL_MINT ? NATIVE_SOL_MINT.slice() : new PublicKey(mint).toBytes();
}

/**
 * Build from the amounts the user confirmed, never a planner's echo. `amountIn` assumes the vault pays no rent to
 * non-vault accounts; if it does, add that to a SOL input's cap. Throws on a non-positive amount or a SOL ↔ wSOL
 * pair.
 */
export function swapBalanceBounds(p: { inputMint: string; amountIn: bigint; outputMint: string; minOut: bigint }): BalanceBound[] {
  if (p.amountIn <= 0n) throw new RangeError(`swap amountIn must be positive, got ${p.amountIn}`);
  if (p.minOut <= 0n) throw new RangeError(`swap minOut must be positive, got ${p.minOut}`);
  const input = boundMint(p.inputMint);
  const output = boundMint(p.outputMint);
  if (bytesEqual(input, output)) {
    throw new RangeError(`swap ${p.inputMint} → ${p.outputMint} is one mint once wSOL counts as SOL`);
  }
  return [
    { mint: input, kind: BalanceBoundKind.MaxOut, amount: p.amountIn },
    { mint: output, kind: BalanceBoundKind.MinIn, amount: p.minOut },
  ];
}
