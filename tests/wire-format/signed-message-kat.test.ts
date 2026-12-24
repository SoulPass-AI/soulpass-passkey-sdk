/**
 * `signed_message_kat.json` is a byte-for-byte copy of the program's vectors. Keep it that way: a self-check cannot
 * catch drift.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { PublicKey } from '@solana/web3.js'
import { bytesToHex as hex, hexToBytes } from '@noble/hashes/utils'
import {
  hashSignedMessage,
  deploymentDomain,
  SIGNED_MESSAGE_ENVELOPE,
  type MachineWalletDeployment,
} from '../../src/wire-format/signed-message'
import {
  computeExecuteMessage,
  computeExecuteEphemeralMessage,
  computeExecuteBoundedMessage,
  EXECUTE_TAG,
  EXECUTE_EPHEMERAL_TAG,
  EXECUTE_BOUNDED_TAG,
} from '../../src/wire-format/operation-hash'
import type { BalanceBound } from '../../src/wire-format/balance-bounds'
import {
  MACHINE_WALLET_TAGS,
  type WalletMessageScope,
  computeCreateWalletMessage,
  computeCloseWalletMessage,
  computeAdvanceNonceMessage,
  computeCreateSessionMessage,
  computeRevokeSessionMessage,
  computeOwnerCloseSessionMessage,
  computeAddAuthorityMessage,
  computeAddAuthorityPopMessage,
  computeRemoveSelfMessage,
  computeRemoveOtherMessage,
  computeSetThresholdMessage,
  computeRotateRootMessage,
  computeProposeRecoveryMessage,
  computeCancelRecoveryMessage,
  computeExecuteRecoveryMessage,
  computeSetRecoveryThresholdMessage,
  computeBumpEpochMessage,
} from '../../src/wire-format/authority-messages'

interface Vector {
  name: string
  domain: string
  tag: string
  payload_field_names: string[]
  payload_parts_hex: string[]
  keccak256_hex: string
}

interface Fixture {
  format: string
  envelope: string
  vectors: Vector[]
}

const fixture: Fixture = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../fixtures/signed_message_kat.json'),
    'utf8',
  ),
)

const DEPLOYMENTS: MachineWalletDeployment[] = ['local', 'devnet', 'mainnet']

const deploymentFor = (domain: string): MachineWalletDeployment => {
  const deployment = DEPLOYMENTS.find(
    (d) => new TextDecoder().decode(deploymentDomain(d)) === domain,
  )
  if (!deployment) throw new Error(`fixture domain ${domain} matches no known deployment`)
  return deployment
}

const u64 = (b: Uint8Array): bigint => {
  expect(b).toHaveLength(8)
  return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true)
}
const u16 = (b: Uint8Array): number => {
  expect(b).toHaveLength(2)
  return new DataView(b.buffer, b.byteOffset).getUint16(0, true)
}
const u8 = (b: Uint8Array): number => {
  expect(b).toHaveLength(1)
  return b[0]!
}

const prefix = (
  parts: Uint8Array[],
  deployment: MachineWalletDeployment,
): { scope: WalletMessageScope; counter: bigint; rest: Uint8Array[] } => {
  const [wallet, creationSlot, counter, maxSlot, ...rest] = parts
  return {
    scope: {
      walletPDA: new PublicKey(wallet!),
      creationSlot: u64(creationSlot!),
      maxSlot: u64(maxSlot!),
      deployment,
    },
    counter: u64(counter!),
    rest,
  }
}

const take = (rest: Uint8Array[], n: number): Uint8Array[] => {
  expect(rest).toHaveLength(n)
  return rest
}

type Recompute = (parts: Uint8Array[], d: MachineWalletDeployment) => Uint8Array

/** `remove_authority_root` is the program's name for `remove_other_v1`. */
const RECOMPUTE: Record<string, Recompute> = {
  create_wallet: ([wallet, maxSlot, scheme, authority, ...extra], deployment) => {
    expect(extra).toHaveLength(0)
    return computeCreateWalletMessage({
      walletPDA: new PublicKey(wallet!),
      maxSlot: u64(maxSlot!),
      sigScheme: u8(scheme!),
      authority: authority!,
      deployment,
    })
  },
  execute: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, fundsNonce: counter }
    const [vaultIndex, innerHash] = take(rest, 2)
    return computeExecuteMessage({ ...base, vaultIndex: u16(vaultIndex!), innerHash: innerHash! })
  },
  execute_ephemeral: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, fundsNonce: counter }
    const [vaultIndex, count, bumps, innerHash] = take(rest, 4)
    expect(u8(count!)).toBe(bumps!.length)
    return computeExecuteEphemeralMessage({
      ...base,
      vaultIndex: u16(vaultIndex!),
      ephemeralSignerBumps: bumps!,
      innerHash: innerHash!,
    })
  },
  execute_bounded: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const [vaultIndex, count, bounds, innerHash] = take(rest, 4)
    expect(bounds!.length).toBe(u8(count!) * 41)
    const parsed: BalanceBound[] = Array.from({ length: u8(count!) }, (_, i) => {
      const e = bounds!.slice(i * 41, i * 41 + 41)
      return { mint: e.slice(0, 32), kind: e[32] as BalanceBound['kind'], amount: u64(e.slice(33)) }
    })
    return computeExecuteBoundedMessage({
      ...scope,
      fundsNonce: counter,
      vaultIndex: u16(vaultIndex!),
      bounds: parsed,
      innerHash: innerHash!,
    })
  },
  advance_nonce: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, fundsNonce: counter }
    take(rest, 0)
    return computeAdvanceNonceMessage(base)
  },
  create_session: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, fundsNonce: counter }
    const [sessionNonce, priorGeneration, sessionDataHash] = take(rest, 3)
    return computeCreateSessionMessage({
      ...base,
      sessionNonce: u64(sessionNonce!),
      priorGeneration: u64(priorGeneration!),
      sessionDataHash: sessionDataHash!,
    })
  },
  revoke_session: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, sessionCreatedSlot: counter }
    const [sessionAuthority] = take(rest, 1)
    return computeRevokeSessionMessage({ ...base, sessionAuthority: sessionAuthority! })
  },
  owner_close_session: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, fundsNonce: counter }
    const [sessionAuthority] = take(rest, 1)
    return computeOwnerCloseSessionMessage({ ...base, sessionAuthority: sessionAuthority! })
  },
  add_authority: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey, threshold] = take(rest, 3)
    return computeAddAuthorityMessage({
      ...base,
      newSigScheme: u8(scheme!),
      newPubkey: pubkey!,
      newThreshold: u8(threshold!),
    })
  },
  add_authority_pop: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey] = take(rest, 2)
    return computeAddAuthorityPopMessage({ ...base, newSigScheme: u8(scheme!), newPubkey: pubkey! })
  },
  remove_self: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey, threshold] = take(rest, 3)
    return computeRemoveSelfMessage({
      ...base,
      sigScheme: u8(scheme!),
      pubkey: pubkey!,
      newThreshold: u8(threshold!),
    })
  },
  remove_authority_root: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey, threshold] = take(rest, 3)
    return computeRemoveOtherMessage({
      ...base,
      sigScheme: u8(scheme!),
      pubkey: pubkey!,
      newThreshold: u8(threshold!),
    })
  },
  set_threshold: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [threshold] = take(rest, 1)
    return computeSetThresholdMessage({ ...base, newThreshold: u8(threshold!) })
  },
  close_wallet: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [vaultIndex, destination] = take(rest, 2)
    return computeCloseWalletMessage({ ...base, vaultIndex: u16(vaultIndex!), destination: destination! })
  },
  rotate_root: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey] = take(rest, 2)
    return computeRotateRootMessage({ ...base, sigScheme: u8(scheme!), pubkey: pubkey! })
  },
  propose_recovery: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey] = take(rest, 2)
    return computeProposeRecoveryMessage({ ...base, sigScheme: u8(scheme!), pubkey: pubkey! })
  },
  execute_recovery: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [scheme, pubkey] = take(rest, 2)
    return computeExecuteRecoveryMessage({ ...base, sigScheme: u8(scheme!), pubkey: pubkey! })
  },
  cancel_recovery: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const [scheme, pubkey] = take(rest, 2)
    return computeCancelRecoveryMessage({
      ...scope,
      etaSlot: counter,
      sigScheme: u8(scheme!),
      pubkey: pubkey!,
    })
  },
  bump_epoch: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, sessionNonce: counter }
    take(rest, 0)
    return computeBumpEpochMessage(base)
  },
  set_recovery_threshold: (parts, d) => {
    const { scope, counter, rest } = prefix(parts, d)
    const base = { ...scope, governanceNonce: counter }
    const [threshold] = take(rest, 1)
    return computeSetRecoveryThresholdMessage({ ...base, recoveryThreshold: u8(threshold!) })
  },
}

const recomputeFor = (vectorName: string): Recompute => {
  const stem = vectorName.replace(/_(local|devnet|mainnet)$/, '')
  const recompute = RECOMPUTE[stem]
  if (!recompute) throw new Error(`no compute*Message entry point for vector stem '${stem}'`)
  return recompute
}

describe('signed-message KATs', () => {
  it('carries 60 vectors (20 operations × 3 deployment domains)', () => {
    expect(fixture.vectors).toHaveLength(60)
  })

  it('reproduces every vector byte-for-byte through the hash primitive', () => {
    for (const vector of fixture.vectors) {
      const actual = hashSignedMessage({
        deployment: deploymentFor(vector.domain),
        tag: new TextEncoder().encode(vector.tag),
        payloadParts: vector.payload_parts_hex.map(hexToBytes),
      })
      expect(hex(actual), `vector ${vector.name}`).toBe(vector.keccak256_hex)
    }
  })

  it('tagSetMatchesKat: the SDK tag table is exactly the fixture tag set', () => {
    const codeTags = Object.values(MACHINE_WALLET_TAGS)
    expect(new Set(codeTags).size).toBe(codeTags.length)
    expect(new Set(codeTags)).toEqual(new Set(fixture.vectors.map((v) => v.tag)))
    for (const tag of codeTags) expect(tag).toMatch(/^machine_wallet_[a-z_]+_v1$/)
  })

  it('pins the envelope this SDK compiles against', () => {
    expect(new TextDecoder().decode(SIGNED_MESSAGE_ENVELOPE)).toBe(fixture.envelope)
  })

  it('covers every deployment the SDK can produce', () => {
    const covered = new Set(fixture.vectors.map((v) => v.domain))
    for (const deployment of DEPLOYMENTS) {
      expect(covered).toContain(new TextDecoder().decode(deploymentDomain(deployment)))
    }
  })
})

/** Field names are the program's. */
const COUNTER_FIELD: Record<string, string> = {
  execute: 'fundsNonce',
  execute_ephemeral: 'fundsNonce',
  execute_bounded: 'fundsNonce',
  advance_nonce: 'fundsNonce',
  create_session: 'fundsNonce',
  revoke_session: 'sessionCreatedSlot',
  owner_close_session: 'fundsNonce',
  add_authority: 'governanceNonce',
  add_authority_pop: 'governanceNonce',
  remove_self: 'governanceNonce',
  remove_authority_root: 'governanceNonce',
  set_threshold: 'governanceNonce',
  close_wallet: 'governanceNonce',
  rotate_root: 'governanceNonce',
  propose_recovery: 'governanceNonce',
  execute_recovery: 'governanceNonce',
  cancel_recovery: 'etaSlot',
  bump_epoch: 'sessionNonce',
  set_recovery_threshold: 'governanceNonce',
}

describe('every compute*Message entry point against the contract vectors', () => {
  it('binds the counter the program binds', () => {
    const field = { fundsNonce: 'nonce_le', sessionNonce: 'session_nonce_le', governanceNonce: 'governance_nonce_le', sessionCreatedSlot: 'session_created_slot_le', etaSlot: 'eta_slot_le' } as const
    for (const v of fixture.vectors) {
      const stem = v.name.replace(/_(local|devnet|mainnet)$/, '')
      if (stem === 'create_wallet') continue
      expect(v.payload_field_names[2], v.name).toBe(field[COUNTER_FIELD[stem] as keyof typeof field])
    }
  })

  const localVectors = fixture.vectors.filter((v) => v.name.endsWith('_local'))

  it('has one local vector per operation, each with an entry point', () => {
    expect(localVectors).toHaveLength(20)
    expect(new Set(localVectors.map((v) => v.name.slice(0, -'_local'.length)))).toEqual(
      new Set(Object.keys(RECOMPUTE)),
    )
  })

  it.each(fixture.vectors.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const actual = recomputeFor(vector.name)(
      vector.payload_parts_hex.map(hexToBytes),
      deploymentFor(vector.domain),
    )
    expect(hex(actual)).toBe(vector.keccak256_hex)
  })
})

describe('tag constants', () => {
  it('Execute, ExecuteEphemeral and ExecuteBounded are different operations, all _v1', () => {
    expect(new TextDecoder().decode(EXECUTE_TAG)).toBe('machine_wallet_execute_v1')
    expect(new TextDecoder().decode(EXECUTE_EPHEMERAL_TAG)).toBe(
      'machine_wallet_execute_ephemeral_v1',
    )
    expect(new TextDecoder().decode(EXECUTE_BOUNDED_TAG)).toBe('machine_wallet_execute_bounded_v1')
  })
})

describe('authority message guards', () => {
  const wallet = new PublicKey(new Uint8Array(32).fill(0xaa))
  const scope = {
    walletPDA: wallet,
    creationSlot: 100n,
    maxSlot: 200n,
    deployment: 'devnet' as const,
  }
  const base = { ...scope, fundsNonce: 5n, sessionNonce: 11n, governanceNonce: 19n }
  const pubkey = Uint8Array.from([0x02, ...new Uint8Array(32).fill(0x42)])

  it('approval and proof-of-possession never share a hash', () => {
    const args = { ...base, newSigScheme: 3, newPubkey: pubkey }
    expect(hex(computeAddAuthorityMessage({ ...args, newThreshold: 2 }))).not.toBe(
      hex(computeAddAuthorityPopMessage(args)),
    )
  })

  it('remove_self and remove_other never share a hash', () => {
    const args = { ...base, sigScheme: 3, pubkey, newThreshold: 1 }
    expect(hex(computeRemoveSelfMessage(args))).not.toBe(hex(computeRemoveOtherMessage(args)))
  })

  it('propose and execute recovery never share a hash', () => {
    const args = { ...base, sigScheme: 3, pubkey }
    expect(hex(computeProposeRecoveryMessage(args))).not.toBe(
      hex(computeExecuteRecoveryMessage(args)),
    )
  })

  it('has no generic nonce: each operation names its own counter', () => {
    // @ts-expect-error — Execute-family messages bind the funds nonce, not a generic one.
    expect(() => computeAdvanceNonceMessage({ ...scope, nonce: 5n })).toThrow()
    // @ts-expect-error — governance operations bind G.
    expect(() => computeSetThresholdMessage({ ...scope, fundsNonce: 5n, newThreshold: 1 })).toThrow()
  })

  it('CreateSession binds N, S and the prior generation in their own positions', () => {
    const hash = new Uint8Array(32).fill(7)
    const msg = (fundsNonce: bigint, sessionNonce: bigint, priorGeneration: bigint) =>
      hex(computeCreateSessionMessage({ ...scope, fundsNonce, sessionNonce, priorGeneration, sessionDataHash: hash }))
    expect(msg(5n, 11n, 0n)).not.toBe(msg(11n, 5n, 0n))
    expect(msg(5n, 11n, 0n)).not.toBe(msg(5n, 11n, 4n))
    expect(msg(5n, 11n, 4n)).not.toBe(msg(5n, 4n, 11n))
  })

  it('CreateSession requires priorGeneration', () => {
    const hash = new Uint8Array(32).fill(7)
    // @ts-expect-error — omitting priorGeneration is a type error and throws at runtime.
    expect(() => computeCreateSessionMessage({ ...scope, fundsNonce: 5n, sessionNonce: 11n, sessionDataHash: hash })).toThrow(
      RangeError,
    )
  })

  it('rejects operands of the wrong width instead of hashing them', () => {
    expect(() => computeCloseWalletMessage({ ...base, vaultIndex: 0, destination: new Uint8Array(31) })).toThrow(
      RangeError,
    )
    expect(() =>
      computeOwnerCloseSessionMessage({ ...base, sessionAuthority: new Uint8Array(33) }),
    ).toThrow(RangeError)
    expect(() =>
      computeAddAuthorityPopMessage({ ...base, newSigScheme: 3, newPubkey: new Uint8Array(32) }),
    ).toThrow(RangeError)
    expect(() => computeSetThresholdMessage({ ...base, newThreshold: 256 })).toThrow(RangeError)
    expect(() =>
      computeRemoveOtherMessage({ ...base, sigScheme: 3, pubkey: new Uint8Array(32), newThreshold: 1 }),
    ).toThrow(RangeError)
    expect(() =>
      computeRemoveSelfMessage({ ...base, sigScheme: 256, pubkey, newThreshold: 1 }),
    ).toThrow(RangeError)
    expect(() =>
      computeProposeRecoveryMessage({ ...base, sigScheme: 3, pubkey: new Uint8Array(34) }),
    ).toThrow(RangeError)
    expect(() =>
      computeSetRecoveryThresholdMessage({ ...base, recoveryThreshold: -1 }),
    ).toThrow(RangeError)
    expect(() =>
      computeRotateRootMessage({ ...base, sigScheme: 3, pubkey: new Uint8Array(32) }),
    ).toThrow(RangeError)
  })
})

describe('header framing invariants', () => {
  const payloadParts = [new Uint8Array(32).fill(0x11)]
  const tag = new TextEncoder().encode('operation_v1')

  it('scopes the hash to the deployment', () => {
    const devnet = hashSignedMessage({ deployment: 'devnet', tag, payloadParts })
    const mainnet = hashSignedMessage({ deployment: 'mainnet', tag, payloadParts })
    expect(hex(devnet)).not.toBe(hex(mainnet))
  })

  it('rejects an unknown deployment instead of defaulting', () => {
    expect(() =>
      hashSignedMessage({
        deployment: 'testnet' as MachineWalletDeployment,
        tag,
        payloadParts,
      }),
    ).toThrow(RangeError)
  })

  it('separates the domain and tag segments', () => {
    const encoder = new TextEncoder()
    const a = hashSignedMessage({ deployment: 'devnet', tag: encoder.encode('b_tag'), payloadParts })
    const b = hashSignedMessage({ deployment: 'devnet', tag: encoder.encode('_tag'), payloadParts })
    expect(hex(a)).not.toBe(hex(b))
  })
})
