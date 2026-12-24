/** Own base58 decoder so challenge computation does not pull in `@solana/web3.js`. */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const DIGIT_VALUES = new Map<string, number>(
  Array.from(ALPHABET, (ch, i) => [ch, i] as const),
);

/** Rejects what `new PublicKey(x)` rejects. */
export function base58ToPubkeyBytes(value: string): Uint8Array {
  return base58ToFixedBytes(value, 32, 'pubkey');
}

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
  if (value.length === 0 || value.length > Math.ceil(size * 1.3658)) throw fail();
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
  // Each leading '1' is one leading zero byte; the total must be exactly `size`.
  let leadingOnes = 0;
  while (leadingOnes < value.length && value[leadingOnes] === '1') leadingOnes++;
  let firstNonZero = 0;
  while (firstNonZero < size && out[firstNonZero] === 0) firstNonZero++;
  if (leadingOnes + (size - firstNonZero) !== size) throw fail();
  return out;
}
