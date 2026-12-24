// @soulpass/passkey-sdk — integration surface.
//
// This entry exports only what a dApp needs to connect, sign, and handle
// failures. The MachineWallet protocol layer (wire formats, account-state
// parsing, PDA derivation primitives) lives behind the './protocol' subpath;
// the wallet-adapter integration behind './solana-adapter'. Keeping the main
// entry small is deliberate: autocomplete here should read like a quickstart,
// not like the protocol spec.

export { SoulPassWallet } from './wallet'
export type {
  SoulPassWalletConfig,
  SoulPassNetwork,
  WalletState,
  SignTransactionSession,
  SignMessageSession,
  BatchSignTransactionSession,
  SignTransactionOptions,
} from './types'

export { SoulPassError, isSoulPassError, isUserDeclined } from './errors'
export type { SoulPassErrorCode } from './errors'

export type { VaultPda, StatePda, VaultPdaKey, StatePdaKey } from './types'
export {
  validateVaultPda,
  validateStatePda,
  asVaultPdaKey,
  asStatePdaKey,
} from './types'

export { detectInAppBrowser, InAppBrowserError } from './environment'
