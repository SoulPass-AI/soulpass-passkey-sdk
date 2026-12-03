/**
 * Minimal base58 (Bitcoin alphabet) pubkey decoder.
 *
 * Exists so challenge computation (`computeInnerHash` → operation hash) does
 * not pull `@solana/web3.js` into consumers' bundles — `signed-message.ts`
 * promises that challenge-only consumers stay web3-free, and a base58 codec
 * is all `inner-hash.ts` ever used web3.js for. Builders whose public API
 * already speaks `PublicKey` (`execute-ix.ts`) keep using web3.js.
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const DIGIT_VALUES = new Map<string, number>(
  Array.from(ALPHABET, (ch, i) => [ch, i] as const),
);

/**
 * Decode a base58 Solana pubkey to its 32 raw bytes. Rejects exactly what
 * `new PublicKey(x)` rejects: characters outside the alphabet, and values
 * that do not decode to 32 bytes (leading `1`s count as leading zero bytes,
 * per the base58 canonical form).
 */
export function base58ToPubkeyBytes(value: string): Uint8Array {
  return base58ToFixedBytes(value, 32, 'pubkey');
}

/** Whether `value` is a base58 Solana transaction signature (exactly 64 bytes). */
export function isBase58Signature(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    base58ToFixedBytes(value, 64, 'signature');
    return true;
  } catch {
    return false;
  }
}

function base58ToFixedBytes(value: string, size: number, what: string): Uint8Array {
  const fail = () => new RangeError(`base58 ${what} must decode to ${size} bytes: '${value}'`);
  // n bytes encode to at most ceil(n·log(256)/log(58)) chars; longer strings
  // would only fail the carry check below after wasted work.
  if (value.length === 0 || value.length > Math.ceil(size * 1.3658)) throw fail();
  // Fixed-width big-endian accumulator: for each digit, out = out * 58 + digit.
  const out = new Uint8Array(size);
  for (const ch of value) {
    const digit = DIGIT_VALUES.get(ch);
    if (digit === undefined) {
      throw new RangeError(`invalid base58 character '${ch}' in ${what} '${value}'`);
    }
    let carry = digit;
    for (let i = size - 1; i >= 0; i--) {
      carry += out[i] * 58;
      out[i] = carry & 0xff;
      carry >>= 8;
    }
    if (carry !== 0) throw fail();
  }
  // Canonical form: each leading '1' stands for one leading zero byte, so the
  // zero prefix plus the numeric payload must fill exactly `size` bytes.
  let leadingOnes = 0;
  while (leadingOnes < value.length && value[leadingOnes] === '1') leadingOnes++;
  let firstNonZero = 0;
  while (firstNonZero < size && out[firstNonZero] === 0) firstNonZero++;
  if (leadingOnes + (size - firstNonZero) !== size) throw fail();
  return out;
}
