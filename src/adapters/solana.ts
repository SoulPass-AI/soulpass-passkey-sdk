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
  PopupConnectSuccessMessage,
  SoulPassWalletConfig,
  SignTransactionSession,
  SignMessageSession,
  BatchSignTransactionSession,
  StatePdaKey,
} from '../types'
import { asStatePdaKey } from '../types'

// --- Trust-boundary validators ---
//
// Re-exported from core (they no longer need `PublicKey`): pass any base58
// PDA that enters from an untrusted source through one of these before it
// gets the brand.
export { validateVaultPda, validateStatePda } from '../types'

export const SoulPassWalletName = 'SoulPass' as WalletName<'SoulPass'>

/** Two public addresses; `restoreSession` validates what comes back. */
type Connected = PopupConnectSuccessMessage['payload']
const CONNECTION_KEY = 'soulpass:adapter-connection'

// Storage can be blocked or absent: the connection then lasts for this page only.
function readConnection(): Connected | null {
  try {
    return JSON.parse(localStorage.getItem(CONNECTION_KEY) ?? 'null') as Connected | null
  } catch {
    return null
  }
}

function writeConnection({ publicKey, walletAddress, accountAddress }: Connected): void {
  try {
    localStorage.setItem(CONNECTION_KEY, JSON.stringify({ publicKey, walletAddress, accountAddress }))
  } catch { /* see above */ }
}

function clearConnection(): void {
  try {
    localStorage.removeItem(CONNECTION_KEY)
  } catch { /* see above */ }
}

export class SoulPassWalletAdapter extends BaseMessageSignerWalletAdapter {
  name = SoulPassWalletName
  url = 'https://soulpass.ai'
  icon = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMy4yNzI3MjcyNzI3MjcyNzMgMjMuMjcyNzI3MjcyNzI3MjczIiBzaGFwZS1yZW5kZXJpbmc9ImNyaXNwRWRnZXMiIHJvbGU9ImltZyIgYXJpYS1sYWJlbD0ic291bHBhc3MiPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9IiMxQzFCMUEiLz48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgzLjYzNjM2MzYzNjM2MzYzNjcgMy4xMzYzNjM2MzYzNjM2MzY3KSI+PHBhdGggZmlsbD0iI0ZGN0VCNiIgZD0iTTEwIDBoMXYxaC0xek05IDFoMnYxaC0yek04IDJoM3YxaC0zek03IDNoNHYxaC00ek02IDRoNXYxaC01ek0xIDVoMXYxaC0xek01IDVoN3YxaC03ek0xMyA1aDF2MWgtMXpNMSA2aDJ2MWgtMnpNNCA2aDN2MWgtM3pNOSA2aDV2MWgtNXpNMSA3aDV2MWgtNXpNMTAgN2g1djFoLTV6TTEgOGgzdjFoLTN6TTEyIDhoM3YxaC0zek0xIDloMnYxaC0yek0xMyA5aDJ2MWgtMnpNMSAxMGgydjFoLTJ6TTEzIDEwaDJ2MWgtMnpNMSAxMWgydjFoLTJ6TTEzIDExaDJ2MWgtMnpNMSAxMmgydjFoLTJ6TTEzIDEyaDJ2MWgtMnpNMSAxM2gydjFoLTJ6TTEzIDEzaDJ2MWgtMnpNMiAxNGgydjFoLTJ6TTEyIDE0aDJ2MWgtMnpNMyAxNWgzdjFoLTN6TTEwIDE1aDN2MWgtM3pNNSAxNmg2djFoLTZ6Ii8+PHBhdGggZmlsbD0iI0ZGRTRGMCIgZD0iTTcgNmgydjFoLTJ6TTYgN2g0djFoLTR6TTQgOGg4djFoLTh6TTMgOWgxdjFoLTF6TTYgOWg0djFoLTR6TTEyIDloMXYxaC0xek0zIDEwaDF2MWgtMXpNNiAxMGg0djFoLTR6TTEyIDEwaDF2MWgtMXpNMyAxMWgxMHYxaC0xMHpNMyAxMmg0djFoLTR6TTkgMTJoNHYxaC00ek0zIDEzaDR2MWgtNHpNOSAxM2g0djFoLTR6TTQgMTRoOHYxaC04ek02IDE1aDR2MWgtNHoiLz48cGF0aCBmaWxsPSIjMUMxQjFBIiBkPSJNNCA5aDJ2MWgtMnpNMTAgOWgydjFoLTJ6TTQgMTBoMnYxaC0yek0xMCAxMGgydjFoLTJ6TTcgMTJoMnYxaC0yek03IDEzaDJ2MWgtMnoiLz48cGF0aCBmaWxsPSIjRkZFNEYwIiBkPSJNMTMgMmgxdjFoLTF6Ii8+PC9nPjwvc3ZnPg==' as const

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

    this.wallet.on('disconnect', () => {
      clearConnection()
      this._publicKey = null
      this._accountAddress = null
      this.emit('disconnect')
    })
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
   * message signing. */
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
   * Null until `connect()` or `autoConnect()` connects.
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
      const connected = await this.wallet.connect()
      writeConnection(connected)
      this.adopt(connected)
    } finally {
      this._connecting = false
    }
  }

  /**
   * Reconnect the wallet this page last connected, from its stored addresses.
   * Never opens the popup: with nothing stored it stays disconnected, like an
   * extension wallet that no longer trusts the site.
   */
  async autoConnect(): Promise<void> {
    const saved = readConnection()
    if (this.connected || saved === null) return
    try {
      this.wallet.restoreSession(saved)
    } catch {
      clearConnection()
      return
    }
    this.adopt(saved)
  }

  async disconnect(): Promise<void> {
    this.wallet.disconnect()
  }

  private adopt({ walletAddress, accountAddress }: Connected): void {
    this._publicKey = new PublicKey(walletAddress)
    this._accountAddress = asStatePdaKey(new PublicKey(accountAddress))
    this.emit('connect', this._publicKey)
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

  /** Self-contained signature bytes, not a 64-byte Ed25519 one: check them with `verifySignedMessage`. */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    return this.wallet.signMessage(message)
  }
}
