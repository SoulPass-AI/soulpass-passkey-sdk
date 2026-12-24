import { describe, it, expect } from 'vitest'
import { MachineWalletDisc, REJECTED_DISCS } from '../../src/wire-format/disc'

describe('MachineWalletDisc', () => {
  // Pinned as data so a typo in `disc.ts` fails here instead of on chain.
  it('is exactly the on-chain instruction.rs dispatcher table', () => {
    expect(MachineWalletDisc).toEqual({
      CreateWallet: 0,
      Execute: 1,
      CloseWallet: 2,
      AdvanceNonce: 3,
      CreateSession: 4,
      SessionExecute: 5,
      RevokeSession: 6,
      SelfRevokeSession: 7,
      CloseSession: 8,
      AddAuthority: 9,
      RemoveAuthority: 10,
      SetThreshold: 11,
      OwnerCloseSession: 12,
      ExecuteWithEphemeralSigners: 16,
      RotateRoot: 17,
      ProposeRecovery: 20,
      CancelRecovery: 21,
      ExecuteRecovery: 22,
      BumpEpoch: 23,
      SetRecoveryThreshold: 24,
      ExecuteBounded: 25,
      ProvideSignerEvidence: 26,
    })
  })

  it('lists every other number in its range as rejected', () => {
    expect(REJECTED_DISCS).toEqual([13, 14, 15, 18, 19])
    const live = new Set<number>(Object.values(MachineWalletDisc))
    for (const d of REJECTED_DISCS) expect(live.has(d)).toBe(false)
  })
})
