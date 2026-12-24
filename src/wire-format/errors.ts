/**
 * machine-wallet `ProgramError::Custom` codes. Retired codes are never reused; one on the wire means the transaction
 * ran against an old build.
 */

export const MachineWalletError = {
  InvalidPrecompileInstruction: 0,
  MessageMismatch: 2,
  InvalidNonce: 3,
  InvalidSignatureOffsets: 4,
  WalletAlreadyInitialized: 5,
  WalletNotInitialized: 6,
  InvalidVaultPDA: 7,
  InvalidWalletPDA: 8,
  InstructionMissing: 9,
  SignatureExpired: 10,
  CpiReentryDenied: 11,
  CpiToSelfDenied: 12,
  TooManyInnerInstructions: 14,
  MissingProgramAccount: 15,
  InvalidDestination: 16,
  InvalidVaultOwner: 17,
  AccountNotWritable: 18,
  SessionExpired: 19,
  SessionRevoked: 20,
  SessionAuthorityMismatch: 21,
  SessionWalletMismatch: 22,
  ProgramNotAllowed: 23,
  SessionAlreadyExists: 24,
  InvalidSessionPDA: 25,
  InvalidSessionData: 27,
  TooManyAllowedPrograms: 28,
  SessionStillActive: 29,
  InsufficientSignatures: 30,
  AuthorityLimitExceeded: 31,
  DuplicateAuthority: 32,
  CannotRemoveLastAuthority: 33,
  InvalidThreshold: 34,
  AuthorityNotFound: 35,
  InvalidAuthorityPubkey: 36,
  TooManyEphemeralSigners: 51,
  InvalidEphemeralSignerBump: 52,
  EphemeralSignerKeyMismatch: 53,
  SignatureExpiryTooFar: 55,
  SessionCashCapExceeded: 56,
  SessionPeriodCapExceeded: 57,
  SessionLifetimeCashCapExceeded: 58,
  SessionSleeveExceeded: 59,
  SessionSleeveFull: 60,
  RootRequired: 62,
  RootNotAnAuthority: 63,
  TooManyCashMints: 64,
  DuplicateCashMint: 65,
  InvalidCashCap: 67,
  SessionCreatorDidNotSign: 68,
  /**
   * A metered call handed out authority over a vault token account, or funded one with a foreign delegate or close
   * authority.
   */
  VaultAuthorityChangeDenied: 69,
  SessionEpochStale: 70,
  NoPendingRecovery: 71,
  RecoveryDelayNotElapsed: 72,
  InvalidRecoveryTarget: 73,
  /**
   * A metered call touched an account through which the vault holds unmetered authority, or sent ATA `RecoverNested`.
   */
  VaultAuthorityDenied: 74,
  SessionSolBudgetMissing: 75,
  /** The session grant changed: never refresh the generation and re-sign the old intent. */
  SessionGenerationMismatch: 76,
  /** Show the pending recovery, never retry: only CancelRecovery or ExecuteRecovery clears it. */
  RecoveryAlreadyPending: 77,
  /**
   * A balance bound was violated and the transaction rolled back. Never loosen the bound and retry on the user's
   * behalf.
   */
  BalanceBoundViolated: 78,
} as const;

export type MachineWalletErrorName = keyof typeof MachineWalletError;
export type MachineWalletErrorCode = (typeof MachineWalletError)[MachineWalletErrorName];

export const RETIRED_ERROR_CODES: readonly number[] = Object.freeze([1, 13, 26, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 54, 61, 66]);

const NAME_BY_CODE: ReadonlyMap<number, MachineWalletErrorName> = new Map(
  (Object.entries(MachineWalletError) as [MachineWalletErrorName, number][]).map(
    ([name, code]) => [code, name],
  ),
);

export function describeMachineWalletError(code: number): string {
  const name = NAME_BY_CODE.get(code);
  if (name !== undefined) return name;
  if (RETIRED_ERROR_CODES.includes(code)) return `retired(${code})`;
  return `unknown(${code})`;
}
