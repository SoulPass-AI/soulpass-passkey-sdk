// ─────────────────────────────────────────────────────────────────────────
// @soulpass/passkey-sdk/protocol — MachineWallet protocol layer.
//
// The TypeScript single source of truth for MachineWallet wire formats,
// account-state parsing, and PDA/signature primitives. Ordinary dApp
// integrations never need this entry — it exists for the popup, for
// advanced flows (ephemeral signers, nonce prediction), and for keeping
// TS / Swift / Rust byte-identical (see ARCHITECTURE.md).
// ─────────────────────────────────────────────────────────────────────────

// ── Deployment + client signing-window policy ────────────────────────────
export {
  MACHINE_WALLET_PROGRAM_ADDRESS,
  MAX_SLOT_WINDOW,
  SOLANA_SLOT_MS,
  ADD_AUTHORITY_CEREMONY_SLOT_WINDOW,
} from './protocol'

// ── Program constants (each mirrors one line of machine-wallet) ──────────
export {
  WALLET_ACCOUNT_TAG,
  SESSION_ACCOUNT_TAG,
  MAX_ALLOWED_PROGRAMS,
  MAX_CASH_MINTS,
  MAX_EPHEMERAL_SIGNERS,
  MAX_INNER_INSTRUCTIONS,
  MAX_SIGNATURE_TTL_SLOTS,
  isNativeSolMint,
  AUTHORITY_PUBKEY_SIZE,
  AUTHORITY_SLOT_SIZE,
  WALLET_HEADER_SIZE,
  MAIN_VAULT_INDEX,
} from './wire-format/constants'
export { describeMachineWalletError } from './wire-format/errors'

// ── PDA derivation ───────────────────────────────────────────────────────
export { deriveWalletPda, deriveVaultPda, deriveSessionPda } from './wire-format/pda'
export { deriveEphemeralSigners, EPHEMERAL_SIGNER_SEED_PREFIX } from './ephemeral-signers'

// ── On-chain account state ───────────────────────────────────────────────
export {
  predictNextExecuteNonce,
  parseWalletState,
  WalletNotDeployedError,
  walletAccountSize,
  SigScheme,
  isRoot,
  findAuthority,
} from './wallet-state'
export type { MachineWalletState, SigSchemeValue, WalletAuthoritySlot } from './wallet-state'
export { assertGovernanceQuorum } from './governance-quorum'
export { parseSessionState, sessionAccountSize, isSessionLive } from './wire-format/session-state'
export type { SessionState } from './wire-format/session-state'

// ── Instructions and the messages their owners sign ──────────────────────
export { MachineWalletDisc } from './wire-format/disc'
export { computeInnerHash } from './wire-format/inner-hash'
export type { InnerInstruction } from './wire-format/inner-hash'
export { BalanceBoundKind, swapBalanceBounds } from './wire-format/balance-bounds'
export type { BalanceBound } from './wire-format/balance-bounds'
export type { MachineWalletDeployment } from './wire-format/signed-message'
export {
  computeCreateWalletMessage,
  computeRevokeSessionMessage,
  computeAddAuthorityMessage,
  computeAddAuthorityPopMessage,
  computeRemoveOtherMessage,
  computeProposeRecoveryMessage,
  computeCancelRecoveryMessage,
  computeExecuteRecoveryMessage,
  computeBumpEpochMessage,
} from './wire-format/authority-messages'
export { encodeExecute } from './wire-format/execute-ix'
export type { ExecuteOperation, EncodedExecute } from './wire-format/execute-ix'
export {
  decodeExecuteIxData,
  decodeSessionExecuteIxData,
  decodeCreateSessionIxData,
} from './wire-format/decode-ix'
export type { DecodedInnerInstruction } from './wire-format/decode-ix'
export type { SessionParams } from './wire-format/session'
export {
  GOVERNED_ACCOUNTS,
  ADD_AUTHORITY_ACCOUNTS,
  REMOVE_AUTHORITY_ACCOUNTS,
  EXECUTE_ACCOUNTS,
  REVOKE_SESSION_ACCOUNTS,
  CREATE_WALLET_ACCOUNTS,
  SESSION_EXECUTE_ACCOUNTS,
  buildCreateWalletIxData,
  buildRevokeSessionIxData,
  buildAddAuthorityIxData,
  buildRemoveAuthorityIxData,
  buildProposeRecoveryIxData,
  buildCancelRecoveryIxData,
  buildExecuteRecoveryIxData,
  buildBumpEpochIxData,
} from './wire-format/instructions'

// ── signMessage: making and verifying one ────────────────────────────────
export { domainSeparate } from './wire-format/message-domain'
export { encodeMessageSignature } from './wire-format/message-signature'
export { verifySignedMessage } from './message-verify'
export type { SignedMessageInput } from './message-verify'

// ── Popup postMessage protocol ───────────────────────────────────────────
// The popup is the other half of every message the SDK sends, so it consumes
// these instead of re-declaring them. Hand-mirrored envelopes are how a new
// message type (PAYMENT_PREPARING) ends up handled on one side only.
export type {
  SDKPaymentDiscoverMessage,
  SDKPaymentPreparingMessage,
  SDKPaymentExecuteMessage,
} from './types'

// ── Payment attempt binding (signed into every payment operation) ────────
export { paymentReferenceFor, paymentMarkerCall, paymentMemoData } from './payment-binding'
