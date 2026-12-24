// Vault and state PDAs are both base58 strings but not interchangeable, so they are branded. `validateVaultPda` /
// `validateStatePda` stamp the brand and throw on a non-canonical 32-byte key.

// `import type` only: web3.js is an optional peer, so nothing here may need it at runtime.
import type { PublicKey } from '@solana/web3.js'
import { base58ToPubkeyBytes } from './wire-format/base58'
import type {
  PaymentAccount,
  PaymentExecution,
  PaymentIntent,
} from './payment-wire'

export type * from './payment-wire'

declare const __vaultPdaBrand: unique symbol
declare const __statePdaBrand: unique symbol
declare const __vaultPdaKeyBrand: unique symbol
declare const __statePdaKeyBrand: unique symbol

export type VaultPda = string & { readonly [__vaultPdaBrand]: true }
export type StatePda = string & { readonly [__statePdaBrand]: true }
export type VaultPdaKey = PublicKey & { readonly [__vaultPdaKeyBrand]: true }
export type StatePdaKey = PublicKey & { readonly [__statePdaKeyBrand]: true }

function assertPubkeyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a base58 string, got ${typeof value}`)
  }
  // Throws RangeError on a bad alphabet or a length other than 32 bytes.
  base58ToPubkeyBytes(value)
}

export function validateVaultPda(s: string): VaultPda {
  assertPubkeyString(s, 'vault PDA')
  return s as VaultPda
}
export function validateStatePda(s: string): StatePda {
  assertPubkeyString(s, 'state PDA')
  return s as StatePda
}

/** Unchecked cast: the caller asserts `pk` is a vault PDA. */
export function asVaultPdaKey(pk: PublicKey): VaultPdaKey { return pk as VaultPdaKey }
/** Unchecked cast: the caller asserts `pk` is a MachineWallet state PDA. */
export function asStatePdaKey(pk: PublicKey): StatePdaKey { return pk as StatePdaKey }

export type SoulPassNetwork = 'mainnet-beta' | 'devnet'

export interface SoulPassWalletConfig {
  network?: SoulPassNetwork
  /** Signing page base URL (default: https://soulpass.ai) */
  walletUrl?: string
  /** soulpass API base (default: derived from `walletUrl`) */
  apiUrl?: string
}

export interface WalletState {
  connected: boolean
  /** The vault PDA, base58; same value as {@link walletAddress}. */
  publicKey: VaultPda | null
  walletAddress: VaultPda | null
  accountAddress: StatePda | null
}

export type SDKMessageType = SDKMessage['type']

export interface SDKConnectMessage {
  type: 'CONNECT'
  id: string
  payload: {
    network: SoulPassNetwork
  }
}

export interface SDKSignTransactionMessage {
  type: 'SIGN_TRANSACTION'
  id: string
  payload: {
    transaction: string
    /**
     * MachineWallet state PDA, never a vault. The signer derives the vault from `(walletAddress, vaultIndex)` and
     * never trusts a vault address from the dApp.
     */
    walletAddress: StatePda
    /** The vault the transaction moves (u16). */
    vaultIndex: number
    network: SoulPassNetwork
    /**
     * Bumps for the ephemeral signer PDAs, one per signer requested from {@link deriveEphemeralSigners}, at most 4;
     * inner accounts using them must set `AccountEntry.FLAG_EPHEMERAL_SIGNER`. Omitted or empty means plain Execute.
     */
    ephemeralSignerBumps?: number[]
  }
}

export interface SDKSignMessageMessage {
  type: 'SIGN_MESSAGE'
  id: string
  payload: {
    message: string
    walletAddress: StatePda
    network: SoulPassNetwork
  }
}

/**
 * First leg of a /wallet/pay session. `displayToken` is required: the wallet renders the intent fetched with it,
 * never the merchant page's relayed `intent`.
 */
export interface SDKPaymentDiscoverMessage {
  type: 'PAYMENT_DISCOVER'
  id: string
  payload: { intent: PaymentIntent; displayToken: string }
}

/** Advisory notice that the merchant is locking an attempt; no reply is awaited. */
export interface SDKPaymentPreparingMessage {
  type: 'PAYMENT_PREPARING'
  id: string
  payload: { settlementOptionId: string }
}

export interface SDKPaymentExecuteMessage {
  type: 'PAYMENT_EXECUTE'
  id: string
  payload: { execution: PaymentExecution }
}

export type SDKMessage =
  | SDKConnectMessage
  | SDKSignTransactionMessage
  | SDKSignMessageMessage
  | SDKPaymentDiscoverMessage
  | SDKPaymentPreparingMessage
  | SDKPaymentExecuteMessage

/** Per-call wallet authorization options; transaction resources live in the v1 message. */
export interface SignTransactionOptions {
  /**
   * Bumps for the ephemeral signer PDAs from {@link deriveEphemeralSigners}; their keys must appear in the inner
   * instructions flagged `FLAG_EPHEMERAL_SIGNER`.
   */
  ephemeralSignerBumps?: number[]
}

export interface SignTransactionSession {
  /**
   * Resolves with the signature once the wallet has submitted the transaction. Calling twice rejects: sessions are
   * single-shot.
   */
  send(
    serializedTx: Uint8Array,
    options?: SignTransactionOptions,
  ): Promise<{ signature: string }>
  /** Closes the popup; a later `send()` rejects with `CANCELLED`. Idempotent. */
  cancel(reason?: string): void
}

/** Like `SignTransactionSession`, but `send()` may be called serially; call `cancel()` when done. */
export type BatchSignTransactionSession = SignTransactionSession

export interface SignMessageSession {
  /** Resolves with the self-contained signature `verifySignedMessage` takes. */
  send(message: Uint8Array): Promise<Uint8Array>
  cancel(reason?: string): void
}

export interface PopupReadyMessage {
  type: 'READY'
}

export interface PopupConnectSuccessMessage {
  type: 'CONNECT_SUCCESS'
  id: string
  payload: {
    publicKey: VaultPda
    walletAddress: VaultPda
    accountAddress: StatePda
  }
}

export interface PopupSignSuccessMessage {
  type: 'SIGN_SUCCESS'
  id: string
  payload: {
    /**
     * SIGN_TRANSACTION: the first signature (base58), or a v2 transaction's message hash (64 lowercase hex), already
     * submitted by the wallet. SIGN_MESSAGE: the `encodeMessageSignature` bytes, base64.
     */
    signature: string
  }
}

export interface PopupPaymentAccountsMessage {
  type: 'PAYMENT_ACCOUNTS'
  id: string
  payload: { accounts: readonly PaymentAccount[] }
}

export interface PopupPaymentSuccessMessage {
  type: 'PAYMENT_SUCCESS'
  id: string
  payload: { transactionId: string }
}

export interface PopupErrorMessage {
  type: 'ERROR'
  id: string
  payload: {
    /** The SDK maps a code outside the SoulPassError inventory to `UNKNOWN`. */
    code:
      | 'USER_REJECTED'
      | 'PASSKEY_FAILED'
      | 'NETWORK_ERROR'
      | 'BAD_REQUEST'
      | 'SIGN_FAILED'
      | 'UNKNOWN'
    message: string
  }
}

export type PopupMessage =
  | PopupReadyMessage
  | PopupConnectSuccessMessage
  | PopupSignSuccessMessage
  | PopupPaymentAccountsMessage
  | PopupPaymentSuccessMessage
  | PopupErrorMessage

export const DEFAULT_WALLET_URL = 'https://soulpass.ai'
export const POPUP_WIDTH = 420
export const POPUP_HEIGHT = 620
