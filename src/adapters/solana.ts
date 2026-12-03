import {
  BaseMessageSignerWalletAdapter,
  WalletName,
  WalletReadyState,
  WalletSignTransactionError,
  WalletSendTransactionError,
} from '@solana/wallet-adapter-base'
import type {
  Connection,
  SendOptions,
  TransactionSignature,
} from '@solana/web3.js'
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js'
import { SolanaTransaction, normalizeDappTransaction } from '../solana-transaction'
import { SoulPassWallet } from '../wallet'
import type {
  SoulPassWalletConfig,
  SoulPassSession,
  SignTransactionSession,
  SignMessageSession,
  BatchSignTransactionSession,
  VaultPda,
  StatePda,
  StatePdaKey,
} from '../types'
import { asStatePdaKey, validateStatePda, validateVaultPda } from '../types'
import { MAIN_VAULT_INDEX } from '../wire-format/constants'
import { deriveVaultPda } from '../wire-format/pda'

// --- Trust-boundary validators ---
//
// Re-exported from core (they no longer need `PublicKey`): pass any base58
// PDA that enters from an untrusted source through one of these before it
// gets the brand.
export { validateVaultPda, validateStatePda } from '../types'

export const SoulPassWalletName = 'SoulPass' as WalletName<'SoulPass'>

export class SoulPassWalletAdapter extends BaseMessageSignerWalletAdapter {
  name = SoulPassWalletName
  url = 'https://soulpass.ai'
  icon = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzIiIGhlaWdodD0iMzIiIHZpZXdCb3g9IjAgMCAzMiAzMiIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48Y2lyY2xlIGN4PSIxNiIgY3k9IjE2IiByPSIxNiIgZmlsbD0iIzA4MDgwYSIvPjx0ZXh0IHg9IjE2IiB5PSIyMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI2M0YTk2MiIgZm9udC1zaXplPSIxNCI+UzwvdGV4dD48L3N2Zz4=' as const

  /**
   * dApps may hand legacy, v0 or v1 transactions; each is rewrapped as the v1
   * draft the wallet's Execute carries ({@link normalizeDappTransaction}).
   */
  readonly supportedTransactionVersions: ReadonlySet<'legacy' | 0 | 1> = new Set(['legacy', 0, 1] as const)

  private wallet: SoulPassWallet
  private _publicKey: PublicKey | null = null
  private _accountAddress: StatePdaKey | null = null
  private _connecting = false

  constructor(config: SoulPassWalletConfig = {}) {
    super()
    this.wallet = new SoulPassWallet(config)

    this.wallet.on('connect', (pk: VaultPda) => {
      this._publicKey = new PublicKey(pk)
      const acct = this.wallet.accountAddress
      this._accountAddress = acct ? asStatePdaKey(new PublicKey(acct)) : null
      this.emit('connect', this._publicKey)
    })

    this.wallet.on('disconnect', () => {
      this._publicKey = null
      this._accountAddress = null
      this.emit('disconnect')
    })

    // Forward matrix-user session so dApps can subscribe via the adapter
    // rather than reaching into the inner wallet. Cast is needed because
    // `BaseMessageSignerWalletAdapter.emit` types are closed to the base
    // event set.
    this.wallet.on('session', (session: SoulPassSession) => {
      ;(this as unknown as {
        emit: (event: 'soulpass-session', session: SoulPassSession) => void
      }).emit('soulpass-session', session)
    })
  }

  /**
   * Matrix-user JWT obtained during the passkey signin popup. Null when
   * disconnected, and for an origin the wallet does not forward its session
   * to (only first-party and registered origins get one).
   * Read after `connect()` resolves, or subscribe to the
   * `'soulpass-session'` event to be notified on each connection.
   */
  get session(): SoulPassSession | null {
    return this.wallet.session
  }

  /**
   * Open the sign popup synchronously inside a click handler so the dApp can
   * preserve transient user activation while async tx-build is still pending.
   * The returned session's `.send(serializedTx)` posts the bytes to the popup
   * once they're ready. See `SoulPassWallet.beginSignTransaction` for the
   * timing rules — this is just a passthrough so dApp code that holds the
   * adapter instance doesn't need a reference to the inner wallet.
   */
  beginSignTransaction(): SignTransactionSession {
    return this.wallet.beginSignTransaction()
  }

  /** Same gesture-preserving two-phase contract as `beginSignTransaction`, for
   * WebAuthn-bound message signing. */
  beginSignMessage(): SignMessageSession {
    return this.wallet.beginSignMessage()
  }

  /**
   * Batch counterpart of `beginSignTransaction` — opens the popup once and
   * handles N consecutive signs in the same window. See
   * `SoulPassWallet.beginBatchSignTransaction` for timing rules and contract.
   */
  beginBatchSignTransaction(): BatchSignTransactionSession {
    return this.wallet.beginBatchSignTransaction()
  }

  get publicKey(): PublicKey | null {
    return this._publicKey
  }

  /**
   * MachineWallet state PDA (NOT the vault PDA the wallet-adapter reports
   * as `publicKey`). The protocol seed for `deriveEphemeralSigners` and
   * `predictNextExecuteNonce`; passing `publicKey` / `walletAddress` (which
   * are both the vault PDA) into those silently breaks disc=16 Execute.
   *
   * Null until `connect()` (or `restoreSession()`) resolves.
   */
  get accountAddress(): StatePdaKey | null {
    return this._accountAddress
  }

  get connecting(): boolean {
    return this._connecting
  }

  get connected(): boolean {
    return this.wallet.connected
  }

  get readyState(): WalletReadyState {
    return WalletReadyState.Installed
  }

  async connect(): Promise<void> {
    this._connecting = true
    try {
      await this.wallet.connect()
    } finally {
      this._connecting = false
    }
  }

  async disconnect(): Promise<void> {
    this.wallet.disconnect()
  }

  /**
   * Restore a previously-persisted SoulPass session so that `beginSign*()`
   * is callable without re-running WebAuthn. Silent: does NOT emit the
   * `connect` event — page-reload bootstraps should not re-trigger
   * wallet-adapter `connect` subscribers (they already ran in the original
   * tab session).
   *
   * Trust boundary: `state` may come from sessionStorage (XSS-tamperable)
   * or dApp user input. The core `SoulPassWallet.restoreSession` validates
   * it (canonical base58, publicKey === walletAddress, vault ≠ state PDA,
   * unexpired session) and throws before anything reaches a popup; the same
   * `validateVaultPda` / `validateStatePda` are exported so dApps can
   * validate at their own persistence boundary too.
   *
   * This layer can derive PDAs, so it also proves the pair belongs together:
   * `walletAddress` must be the main vault of `accountAddress`. Without it a
   * rewritten `walletAddress` restores as any address at all, and the dApp
   * shows it as the user's receiving address. Throws `TypeError` before any
   * state changes.
   */
  restoreSession(state: {
    publicKey: VaultPda
    walletAddress: VaultPda
    accountAddress: StatePda
    session: SoulPassSession | null
  }): void {
    const vaultKey = new PublicKey(validateVaultPda(state.walletAddress))
    const acctKey = new PublicKey(validateStatePda(state.accountAddress))
    if (!deriveVaultPda(acctKey, MAIN_VAULT_INDEX).address.equals(vaultKey)) {
      throw new TypeError('restoreSession: walletAddress is not the main vault of accountAddress')
    }
    this.wallet.restoreSession(state)
    this._publicKey = vaultKey
    this._accountAddress = asStatePdaKey(acctKey)
  }

  /**
   * SoulPass signs + submits in a single WebAuthn-bound step. There is no
   * "pre-signed tx" to hand back to the dApp — attempting to return one would
   * lose the Execute wrapper and the passkey signature beside it. dApps should
   * use sendTransaction.
   */
  async signTransaction<T extends Transaction | VersionedTransaction>(_transaction: T): Promise<T> {
    throw new WalletSignTransactionError(
      'SoulPass does not expose signTransaction — use sendTransaction (one-step sign+submit).',
    )
  }

  async sendTransaction<T extends Transaction | VersionedTransaction | SolanaTransaction>(
    transaction: T,
    connection: Connection,
    _options?: SendOptions,
  ): Promise<TransactionSignature> {
    // V0 lookups resolve through `connection`; the dApp's compute budget is
    // dropped (the wallet simulates and sets it) and its heap request kept.
    let tx: SolanaTransaction
    try {
      tx = await normalizeDappTransaction(transaction, connection, this._publicKey ? { payerKey: this._publicKey } : {})
    } catch (error) {
      throw new WalletSendTransactionError(error instanceof Error ? error.message : String(error), error)
    }
    return this.wallet.signAndSendTransaction(tx.serialize())
  }

  /**
   * Returns only the raw WebAuthn assertion signature. A dApp cannot verify
   * this byte sequence against a Solana Ed25519 public key — passkey-aware
   * dApps should call `SoulPassWallet.signMessage` directly to also receive
   * `authenticatorData` + `clientDataJSON` (checked with `verifySignedMessage`).
   */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const result = await this.wallet.signMessage(message)
    return result.signature
  }
}
