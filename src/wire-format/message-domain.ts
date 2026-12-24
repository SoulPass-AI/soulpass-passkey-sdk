/** Domain separation for `signMessage`; any byte drift breaks every dApp verifier. */

import { concatBytes, u32LE } from './_bytes';

/** The leading 0x19 (from EIP-191) starts no other Solana or Ethereum signing preimage. */
export const MESSAGE_DOMAIN = new TextEncoder().encode(
  '\x19SoulPass Signed Message v2:\n',
);

/**
 * `MESSAGE_DOMAIN || u32_le(len(origin)) || origin || u32_le(len(message)) || message`. `origin` must be the
 * browser-attested `event.origin`; throws `TypeError` if it is not a canonical serialized origin.
 */
export function domainSeparate(origin: string, message: Uint8Array): Uint8Array {
  assertSerializedOrigin(origin);
  const originBytes = new TextEncoder().encode(origin);
  return concatBytes([
    MESSAGE_DOMAIN,
    u32LE(originBytes.length),
    originBytes,
    u32LE(message.length),
    message,
  ]);
}

function assertSerializedOrigin(origin: string): void {
  let serialized: string;
  try {
    serialized = new URL(origin).origin;
  } catch {
    serialized = 'null';
  }
  if (serialized === 'null' || serialized !== origin) {
    throw new TypeError(
      `domainSeparate: origin must be a serialized origin like "https://app.example", got ${JSON.stringify(origin)}`,
    );
  }
}
