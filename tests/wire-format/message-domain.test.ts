import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2';

import { base64urlNoPad } from '../../src/encoding';
import {
  MESSAGE_DOMAIN,
  domainSeparate,
} from '../../src/wire-format/message-domain';
import { u32LE } from '../../src/wire-format/_bytes';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const enc = new TextEncoder();

// ============================================================================
// Shared vectors — the web wallet popup pins the same file byte for byte
// ============================================================================

const VECTORS = resolve(import.meta.dirname, '../fixtures/message-domain-vectors.json');
const file = JSON.parse(readFileSync(VECTORS, 'utf8')) as {
  vectors: {
    name: string;
    origin: string;
    messageHex: string;
    preimageHex: string;
    challengeHex: string;
    challengeBase64url: string;
  }[];
};

describe('message-domain-vectors.json', () => {
  it('sha256 is pinned (soulpass-ai fixtures/message-domain-vectors.json is a byte copy)', () => {
    expect(createHash('sha256').update(readFileSync(VECTORS)).digest('hex')).toBe(
      '9a45a5ef08252b1f5a60a2634a623f8947f53f66afc29e2291cc48d8dba8b2c0',
    );
  });

  it.each(file.vectors)('$name', (v) => {
    const preimage = domainSeparate(v.origin, Buffer.from(v.messageHex, 'hex'));
    expect(hex(preimage)).toBe(v.preimageHex);
    expect(hex(sha256(preimage))).toBe(v.challengeHex);
    expect(base64urlNoPad(sha256(preimage))).toBe(v.challengeBase64url);
  });

  it('the same message under two origins has two challenges', () => {
    const [a, b] = file.vectors;
    expect(a.messageHex).toBe(b.messageHex);
    expect(a.origin).not.toBe(b.origin);
    expect(a.challengeHex).not.toBe(b.challengeHex);
  });
});

// ============================================================================
// MESSAGE_DOMAIN — bit-level constant, any drift breaks every dApp verifier
// ============================================================================

describe('MESSAGE_DOMAIN', () => {
  it('is the versioned EIP-191-style namespace, byte for byte', () => {
    expect(hex(MESSAGE_DOMAIN)).toBe(
      // \x19 S o u l P a s s ␠ S i g n e d ␠ M e s s a g e ␠ v 2 : \n
      '19536f756c50617373205369676e6564204d6573736167652076323a0a',
    );
  });
});

// ============================================================================
// domainSeparate — origin-bound, length-prefixed preimage
// ============================================================================

describe('domainSeparate', () => {
  const D = MESSAGE_DOMAIN.length;

  it('lays out domain || u32le(len origin) || origin || u32le(len message) || message', () => {
    const origin = 'https://a.example';
    const out = domainSeparate(origin, Uint8Array.of(0xde, 0xad));
    expect(hex(out)).toBe(
      hex(MESSAGE_DOMAIN) + '11000000' + hex(enc.encode(origin)) + '02000000' + 'dead',
    );
  });

  it('encodes the message length as u32 little-endian', () => {
    // 0x223344 rather than 0x11223344 keeps the worker's memory small while
    // still exercising three distinct byte positions.
    const origin = 'https://a.example';
    const out = domainSeparate(origin, new Uint8Array(0x00223344));
    const at = D + 4 + origin.length;
    expect(Array.from(out.subarray(at, at + 4))).toEqual([0x44, 0x33, 0x22, 0x00]);
  });

  it('length-prefix aliasing at 2^32 is unreachable: u32LE throws instead of wrapping', () => {
    expect(() => u32LE(2 ** 32)).toThrow(RangeError);
    expect(() => u32LE(2 ** 32 + 5)).toThrow(RangeError);
  });

  it('moving bytes between origin and message changes the preimage', () => {
    // Without the origin length, "https://a.example" + "x…" and
    // "https://a.examplex" + "…" would concatenate identically.
    const a = domainSeparate('https://a.example', enc.encode('x1'));
    const b = domainSeparate('https://a.examplex', enc.encode('1'));
    expect(hex(a)).not.toBe(hex(b));
  });

  it('a trailing NUL is not its truncation', () => {
    const a = domainSeparate('https://a.example', Uint8Array.of(1, 2, 3));
    const b = domainSeparate('https://a.example', Uint8Array.of(1, 2, 3, 0));
    expect(hex(a)).not.toBe(hex(b));
  });

  it.each([
    ['a trailing slash', 'https://a.example/'],
    ['a path', 'https://a.example/login'],
    ['upper case', 'https://A.example'],
    ['a default port', 'https://a.example:443'],
    ['a bare host', 'a.example'],
    ['the opaque origin', 'null'],
    ['a data: URL', 'data:text/plain,hi'],
    ['the empty string', ''],
  ])('refuses %s as the origin', (_name, origin) => {
    expect(() => domainSeparate(origin, new Uint8Array(0))).toThrow(TypeError);
  });
});
