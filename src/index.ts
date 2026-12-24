// The dApp integration surface; protocol internals are behind './protocol' and the wallet adapter behind
// './solana-adapter'.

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
