/**
 * SoulPass signed-message domain separation — the cross-device contract for
 * "sign this arbitrary message" flows. Any byte-level drift here breaks every
 * dApp verifier. TS-only today: no Swift or Rust counterpart exists (tracked
 * in the ARCHITECTURE.md contract table); `tests/fixtures/message-domain-vectors.json`
 * is the byte contract the web wallet popup pins.
 */

import { concatBytes, u32LE } from './_bytes';

/**
 * Namespace bytes for SoulPass message signing. The "\x19" leading byte is
 * borrowed from EIP-191 — it is not a valid starting byte for any other
 * Solana or Ethereum signing scheme we know of, which makes the resulting
 * preimage provably distinct. "v2" marks the origin-bound layout: the
 * unbound one (`\x19SoulPass Signed Message:\n || u32(len) || message`) is
 * gone, and a preimage that starts with this string can only be the one below.
 */
export const MESSAGE_DOMAIN = new TextEncoder().encode(
  '\x19SoulPass Signed Message v2:\n',
);

/**
 * Build the preimage that will be SHA-256'd into a WebAuthn challenge:
 *   MESSAGE_DOMAIN || u32_le(len(origin)) || origin || u32_le(len(message)) || message
 *
 * `origin` is the requesting page's serialized origin (`https://app.example`,
 * `http://localhost:3000`) as the browser attests it — the wallet takes it
 * from the opener's `event.origin`, never from anything the dApp says about
 * itself. Binding it makes a signature one site obtained useless to another.
 *
 * Both lengths sit inside the preimage so no (origin, message) pair aliases
 * another: without them `origin || message` could be re-split at any byte.
 *
 * Throws `TypeError` when `origin` is not a canonical serialized origin (a
 * trailing slash, a path, upper case, a default port, or the opaque `null`):
 * a verifier passing a near-miss would otherwise get a silent `false`.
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
