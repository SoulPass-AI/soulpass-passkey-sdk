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

// Pass any PDA from an untrusted source through one of these.
export { validateVaultPda, validateStatePda } from '../types'

export const SoulPassWalletName = 'SoulPass' as WalletName<'SoulPass'>

type Connected = PopupConnectSuccessMessage['payload']
const CONNECTION_KEY = 'soulpass:adapter-connection'

// Storage can be blocked: the connection then lasts for this page only.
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
  } catch { }
}

function clearConnection(): void {
  try {
    localStorage.removeItem(CONNECTION_KEY)
  } catch { }
}

export class SoulPassWalletAdapter extends BaseMessageSignerWalletAdapter {
  name = SoulPassWalletName
  url = 'https://soulpass.ai'
  icon = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMy4yNzI3MjcyNzI3MjcyNzMgMjMuMjcyNzI3MjcyNzI3MjczIiBzaGFwZS1yZW5kZXJpbmc9ImNyaXNwRWRnZXMiIHJvbGU9ImltZyIgYXJpYS1sYWJlbD0ic291bHBhc3MiPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9IiMxQzFCMUEiLz48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgzLjYzNjM2MzYzNjM2MzYzNjcgMy4xMzYzNjM2MzYzNjM2MzY3KSI+PHBhdGggZmlsbD0iI0ZGN0VCNiIgZD0iTTEwIDBoMXYxaC0xek05IDFoMnYxaC0yek04IDJoM3YxaC0zek03IDNoNHYxaC00ek02IDRoNXYxaC01ek0xIDVoMXYxaC0xek01IDVoN3YxaC03ek0xMyA1aDF2MWgtMXpNMSA2aDJ2MWgtMnpNNCA2aDN2MWgtM3pNOSA2aDV2MWgtNXpNMSA3aDV2MWgtNXpNMTAgN2g1djFoLTV6TTEgOGgzdjFoLTN6TTEyIDhoM3YxaC0zek0xIDloMnYxaC0yek0xMyA5aDJ2MWgtMnpNMSAxMGgydjFoLTJ6TTEzIDEwaDJ2MWgtMnpNMSAxMWgydjFoLTJ6TTEzIDExaDJ2MWgtMnpNMSAxMmgydjFoLTJ6TTEzIDEyaDJ2MWgtMnpNMSAxM2gydjFoLTJ6TTEzIDEzaDJ2MWgtMnpNMiAxNGgydjFoLTJ6TTEyIDE0aDJ2MWgtMnpNMyAxNWgzdjFoLTN6TTEwIDE1aDN2MWgtM3pNNSAxNmg2djFoLTZ6Ii8+PHBhdGggZmlsbD0iI0ZGRTRGMCIgZD0iTTcgNmgydjFoLTJ6TTYgN2g0djFoLTR6TTQgOGg4djFoLTh6TTMgOWgxdjFoLTF6TTYgOWg0djFoLTR6TTEyIDloMXYxaC0xek0zIDEwaDF2MWgtMXpNNiAxMGg0djFoLTR6TTEyIDEwaDF2MWgtMXpNMyAxMWgxMHYxaC0xMHpNMyAxMmg0djFoLTR6TTkgMTJoNHYxaC00ek0zIDEzaDR2MWgtNHpNOSAxM2g0djFoLTR6TTQgMTRoOHYxaC04ek02IDE1aDR2MWgtNHoiLz48cGF0aCBmaWxsPSIjMUMxQjFBIiBkPSJNNCA5aDJ2MWgtMnpNMTAgOWgydjFoLTJ6TTQgMTBoMnYxaC0yek0xMCAxMGgydjFoLTJ6TTcgMTJoMnYxaC0yek03IDEzaDJ2MWgtMnoiLz48cGF0aCBmaWxsPSIjRkZFNEYwIiBkPSJNMTMgMmgxdjFoLTF6Ii8+PC9nPjwvc3ZnPg==' as const

  /** Legacy, v0 and v1 inputs are all rewrapped as a v1 draft. */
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

  /** Passthrough; same user-gesture rule as `SoulPassWallet.beginSignTransaction`. */
  beginSignTransaction(): SignTransactionSession {
    return this.wallet.beginSignTransaction()
  }

  beginSignMessage(): SignMessageSession {
    return this.wallet.beginSignMessage()
  }

  beginBatchSignTransaction(): BatchSignTransactionSession {
    return this.wallet.beginBatchSignTransaction()
  }

  get publicKey(): PublicKey | null {
    return this._publicKey
  }

  /**
   * MachineWallet state PDA, not `publicKey` (the vault); it is what `deriveEphemeralSigners` and
   * `predictNextExecuteNonce` take. Null until connected.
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

  /** Restores the last connection from stored addresses; never opens the popup. */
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

  /** Always throws: SoulPass signs and submits in one step, so use `sendTransaction`. */
  async signTransaction<T extends Transaction | VersionedTransaction>(_transaction: T): Promise<T> {
    throw new WalletSignTransactionError(
      'soulpass does not expose signTransaction — use sendTransaction (one-step sign+submit).',
    )
  }

  async sendTransaction<T extends Transaction | VersionedTransaction | SolanaTransaction>(
    transaction: T,
    connection: Connection,
    _options?: SendOptions,
  ): Promise<TransactionSignature> {
    // The dApp's compute budget is dropped except its heap request.
    let tx: SolanaTransaction
    try {
      tx = await normalizeDappTransaction(transaction, connection, this._publicKey ? { payerKey: this._publicKey } : {})
    } catch (error) {
      throw new WalletSendTransactionError(error instanceof Error ? error.message : String(error), error)
    }
    return this.wallet.signAndSendTransaction(tx.serialize())
  }

  /** Returns self-contained signature bytes, not a 64-byte Ed25519 one: check them with `verifySignedMessage`. */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    return this.wallet.signMessage(message)
  }
}
