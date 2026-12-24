export const MachineWalletDisc = {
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
} as const;

export type MachineWalletDiscValue =
  (typeof MachineWalletDisc)[keyof typeof MachineWalletDisc];
