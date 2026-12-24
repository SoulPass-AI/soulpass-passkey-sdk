import { PopupManager } from './popup-manager'
import { PopupSession } from './popup-session'
import { base64ToUint8Array, uint8ArrayToBase64 } from './encoding'
import { SoulPassError, isSoulPassErrorCode } from './errors'
import { resolveWalletEndpoints } from './matrix-http'
import { SignChannelClient, generateChannelId, SIGN_CHANNEL_PARAM, type SignChannelResult } from './sign-channel'
import type {
  SoulPassWalletConfig,
  PopupConnectSuccessMessage,
  PopupMessage,
  PopupErrorMessage,
  SDKMessage,
  SDKSignTransactionMessage,
  SDKSignMessageMessage,
  SignTransactionSession,
  SignMessageSession,
  BatchSignTransactionSession,
  SignTransactionOptions,
  VaultPda,
  StatePda,
} from './types'
import { validateStatePda, validateVaultPda } from './types'
import { bytesEqual } from './wire-format/_bytes'
import { base58ToPubkeyBytes, isBase58Signature } from './wire-format/base58'
import { MAIN_VAULT_INDEX } from './wire-format/constants'
import { deriveVaultAddress } from './wire-format/program-address'
import type {
  PaymentAccount,
  PaymentAuthorizationSession,
  PaymentExecution,
  PaymentIntent,
} from './payment-wire'

type ConnectResult = PopupConnectSuccessMessage['payload']

type EventType = 'connect' | 'disconnect' | 'accountChanged'
type EventHandler = (...args: any[]) => void

type PendingReply<T> = {
  resolve: (value: T) => void
  reject: (error: Error) => void
}

/**
 * The popup flow has no deadline, but once the iOS app may have taken it over there is no window to watch. Matches
 * the relay channel TTL (300s).
 */
const SIGN_CHANNEL_TIMEOUT_MS = 300_000

/**
 * A committed (broadcast-locked) mailbox keeps its result slot for another 300s; past that the outcome is unknown,
 * not a timeout.
 */
const SIGN_CHANNEL_COMMITTED_GRACE_MS = 300_000

/** A code this build does not know becomes UNKNOWN, with the original kept in the message. */
function popupError(payload: PopupErrorMessage['payload']): SoulPassError {
  const code = isSoulPassErrorCode(payload.code) ? payload.code : 'UNKNOWN'
  const detail = code === payload.code ? payload.message : `${String(payload.code)}: ${payload.message}`
  return new SoulPassError(code, detail)
}

export class SoulPassWallet {
  private config: Required<Pick<SoulPassWalletConfig, 'network'>> & SoulPassWalletConfig
  private popup: PopupManager
  private signChannel: SignChannelClient
  private events = new Map<EventType, Set<EventHandler>>()

  private _connected = false
  private _walletAddress: VaultPda | null = null
  private _accountAddress: StatePda | null = null

  constructor(config: SoulPassWalletConfig = {}) {
    this.config = {
      network: config.network ?? 'mainnet-beta',
      ...config,
    }
    const { walletOrigin, apiUrl } = resolveWalletEndpoints(config)
    this.popup = new PopupManager(walletOrigin)
    this.signChannel = new SignChannelClient(apiUrl)
  }

  get connected(): boolean { return this._connected }
  get publicKey(): VaultPda | null { return this._walletAddress }
  get walletAddress(): VaultPda | null { return this._walletAddress }
  get accountAddress(): StatePda | null { return this._accountAddress }

  async connect(): Promise<ConnectResult> {
    return new Promise((resolve, reject) => {
      const id = this.popup.generateId()
      const session = new PopupSession(this.popup)

      session.listen(() => id, (msg) => {
        if (msg.type === 'CONNECT_SUCCESS') {
          session.dispose()
          resolve(this.handleConnectSuccess(msg.payload))
        } else if (msg.type === 'ERROR') {
          session.dispose()
          reject(popupError(msg.payload))
        }
      })

      session.open('/wallet/connect')
      // Closing the popup with the OS ✕ emits no postMessage; without the watchdog the promise never settles.
      session.watchClose(() => {
        session.dispose()
        reject(new SoulPassError('POPUP_CLOSED', 'user closed the wallet window'))
      })
      session.send({
        type: 'CONNECT',
        id,
        payload: { network: this.config.network },
      })
    })
  }

  /**
   * Opens the sign popup; `send()` the serialized transaction once it is built. Must be called synchronously from a
   * click or pointer handler, or the browser opens a tab instead of a popup.
   */
  beginSignTransaction(): SignTransactionSession {
    this.assertConnected()
    // iOS may take the sign URL over via universal link; the channel id tells the app which relay mailbox to claim.
    const channelId = generateChannelId()
    return this.beginSign<{ signature: string }, SignTransactionOptions, SDKSignTransactionMessage>(
      `/wallet/sign?${SIGN_CHANNEL_PARAM}=${channelId}`,
      (id, data: Uint8Array, options?: SignTransactionOptions) => ({
        type: 'SIGN_TRANSACTION',
        id,
        payload: this.buildSignTxPayload(data, options),
      }),
      (msg) => ({ signature: msg.payload.signature }),
      (message, settle) => this.startRelayLeg(channelId, message.payload, settle),
    )
  }

  /** Two-phase `signMessage`; same user-gesture requirement as `beginSignTransaction`. */
  beginSignMessage(): SignMessageSession {
    this.assertConnected()
    return this.beginSign<Uint8Array>(
      '/wallet/message',
      (id, data: Uint8Array) => ({
        type: 'SIGN_MESSAGE',
        id,
        payload: {
          message: uint8ArrayToBase64(data),
          ...this.signContext,
        },
      }),
      (msg) => base64ToUint8Array(msg.payload.signature),
    )
  }

  /** Opens the `/wallet/pay` checkout popup. Must be called synchronously from a click or pointer handler. */
  beginPaymentAuthorization(): PaymentAuthorizationSession {
    const id = this.popup.generateId()
    const session = new PopupSession(this.popup)
    let phase: 'idle' | 'discovering' | 'discovered' | 'executing' = 'idle'
    let discovery: PendingReply<readonly PaymentAccount[]> | null = null
    let execution: PendingReply<{ transactionId: string }> | null = null
    // A wallet ERROR can arrive between legs, with no promise pending; kept so the next leg rejects with the wallet's
    // code.
    let terminalError: Error | null = null
    const rejectPending = (error: Error) => {
      discovery?.reject(error)
      discovery = null
      execution?.reject(error)
      execution = null
    }

    session.listen(() => id, (msg) => {
      if (msg.type === 'PAYMENT_ACCOUNTS') {
        phase = 'discovered'
        discovery?.resolve(msg.payload.accounts)
        discovery = null
      } else if (msg.type === 'PAYMENT_SUCCESS') {
        execution?.resolve({ transactionId: msg.payload.transactionId })
        execution = null
        session.dispose()
      } else if (msg.type === 'ERROR') {
        const error = popupError(msg.payload)
        terminalError = error
        rejectPending(error)
        // The wallet's fatal-error screen stays open for the user to read, so detach without closing the window.
        session.dispose({ keepWindowOpen: true })
      }
    })

    session.open('/wallet/pay')
    session.watchClose(() => {
      rejectPending(new SoulPassError('POPUP_CLOSED', 'user closed the payment window'))
      session.dispose()
    })

    const leg = <T>(
      message: SDKMessage,
      bind: (pending: PendingReply<T>) => void,
    ): Promise<T> => {
      if (session.closed) {
        return Promise.reject(
          terminalError ?? new SoulPassError('CANCELLED', 'payment session is closed'),
        )
      }
      return new Promise<T>((resolve, reject) => {
        bind({ resolve, reject })
        session.send(message)
      })
    }

    return {
      getPaymentAccounts: (intent: PaymentIntent, displayToken: string) => {
        if (phase !== 'idle') {
          return Promise.reject(
            new SoulPassError('SESSION_USED', 'Payment account discovery is single-shot'),
          )
        }
        phase = 'discovering'
        // The relayed intent is only a first-paint hint: the popup renders canonical state fetched with the display
        // token.
        return leg<readonly PaymentAccount[]>(
          { type: 'PAYMENT_DISCOVER', id, payload: { intent, displayToken } },
          (pending) => {
            discovery = pending
          },
        )
      },
      notifyPreparing: (settlementOptionId: string) => {
        if (phase !== 'discovered') return
        session.send({ type: 'PAYMENT_PREPARING', id, payload: { settlementOptionId } })
      },
      execute: (paymentExecution: PaymentExecution) => {
        if (phase === 'idle' || phase === 'discovering') {
          return Promise.reject(
            new SoulPassError(
              'PROTOCOL_ERROR',
              'Discover payment accounts before requesting authorization',
            ),
          )
        }
        if (phase === 'executing') {
          return Promise.reject(
            new SoulPassError('SESSION_USED', 'Payment execution is single-shot'),
          )
        }
        phase = 'executing'
        return leg<{ transactionId: string }>(
          { type: 'PAYMENT_EXECUTE', id, payload: { execution: paymentExecution } },
          (pending) => {
            execution = pending
          },
        )
      },
      cancel: (reason?: string) => {
        if (session.closed) return
        rejectPending(new SoulPassError('CANCELLED', reason ?? 'payment session cancelled'))
        session.dispose()
      },
    }
  }

  /**
   * Opens one popup for N consecutive signs; call `send()` serially, then `cancel()` (idempotent). Must be called
   * synchronously from a click or pointer handler.
   */
  beginBatchSignTransaction(): BatchSignTransactionSession {
    this.assertConnected()

    const session = new PopupSession(this.popup)
    let currentPending: PendingReply<{ signature: string }> | null = null
    let currentId: string | null = null

    const takePending = () => {
      const pending = currentPending
      currentPending = null
      currentId = null
      return pending
    }

    session.listen(() => currentId, (msg) => {
      if (msg.type === 'SIGN_SUCCESS') {
        takePending()?.resolve({ signature: msg.payload.signature })
      } else if (msg.type === 'ERROR') {
        const pending = takePending()
        session.dispose()
        pending?.reject(popupError(msg.payload))
      }
    })

    session.open('/wallet/sign')
    session.watchClose(() => {
      const pending = takePending()
      session.dispose()
      pending?.reject(new SoulPassError('POPUP_CLOSED', 'user closed the wallet window'))
    })

    return {
      send: (
        serializedTx: Uint8Array,
        options?: SignTransactionOptions,
      ): Promise<{ signature: string }> => {
        if (session.closed) return Promise.reject(new SoulPassError('CANCELLED', 'batch session is closed'))
        if (currentPending) return Promise.reject(new SoulPassError('SEND_IN_FLIGHT', 'Previous send() is still pending — batch is single-in-flight'))
        return new Promise<{ signature: string }>((resolve, reject) => {
          const id = this.popup.generateId()
          currentId = id
          currentPending = { resolve, reject }
          session.send({
            type: 'SIGN_TRANSACTION',
            id,
            payload: this.buildSignTxPayload(serializedTx, options),
          })
        })
      },
      cancel: (reason?: string): void => {
        const pending = takePending()
        session.dispose()
        pending?.reject(new SoulPassError('CANCELLED', reason ?? 'batch session cancelled'))
      },
    }
  }

  /** `beginSignTransaction()` plus `send()`, for transaction bytes already built in the click's tick. */
  async signTransaction(
    serializedTx: Uint8Array,
    options?: SignTransactionOptions,
  ): Promise<{ signature: string }> {
    return this.beginSignTransaction().send(serializedTx, options)
  }

  async signAndSendTransaction(
    serializedTx: Uint8Array,
    options?: SignTransactionOptions,
  ): Promise<string> {
    const { signature } = await this.signTransaction(serializedTx, options)
    return signature
  }

  /**
   * Signs with the wallet's ML-DSA-44 key, bound to this page's origin. The returned bytes are what
   * `verifySignedMessage` takes.
   */
  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    return this.beginSignMessage().send(message)
  }

  disconnect(): void {
    this._connected = false
    this._walletAddress = null
    this._accountAddress = null
    this.popup.close()
    this.emit('disconnect')
  }

  /**
   * Restores a persisted `connect()` payload after a reload without re-running WebAuthn; does not emit `connect`. The
   * state is untrusted: throws `TypeError`/`RangeError` unless both addresses are canonical, `publicKey` equals
   * `walletAddress`, and that is the main vault of `accountAddress`.
   */
  restoreSession(state: {
    publicKey: VaultPda
    walletAddress: VaultPda
    accountAddress: StatePda
  }): void {
    if (state === null || typeof state !== 'object') {
      throw new TypeError('restoreSession: state must be an object')
    }
    const walletAddress = validateVaultPda(state.walletAddress)
    const accountAddress = validateStatePda(state.accountAddress)
    if (state.publicKey !== walletAddress) {
      throw new TypeError('restoreSession: publicKey must equal walletAddress (both carry the vault PDA)')
    }
    const mainVault = deriveVaultAddress(base58ToPubkeyBytes(accountAddress), MAIN_VAULT_INDEX).address
    if (!bytesEqual(base58ToPubkeyBytes(walletAddress), mainVault)) {
      throw new TypeError('restoreSession: walletAddress is not the main vault of accountAddress')
    }
    this._connected = true
    this._walletAddress = walletAddress
    this._accountAddress = accountAddress
  }

  on(event: EventType, handler: EventHandler): void {
    if (!this.events.has(event)) this.events.set(event, new Set())
    this.events.get(event)!.add(handler)
  }

  off(event: EventType, handler: EventHandler): void {
    this.events.get(event)?.delete(handler)
  }

  private handleConnectSuccess(payload: ConnectResult): ConnectResult {
    this._connected = true
    this._walletAddress = payload.walletAddress
    this._accountAddress = payload.accountAddress
    this.emit('connect', payload.walletAddress)
    return payload
  }

  private assertConnected(): void {
    if (!this._connected) throw new SoulPassError('NOT_CONNECTED', 'Wallet not connected')
  }

  private get signContext() {
    return {
      walletAddress: this._accountAddress!,
      network: this.config.network,
    }
  }

  private buildSignTxPayload(
    serializedTx: Uint8Array,
    options?: SignTransactionOptions,
  ): SDKSignTransactionMessage['payload'] {
    return {
      transaction: uint8ArrayToBase64(serializedTx),
      ...this.signContext,
      vaultIndex: MAIN_VAULT_INDEX,
      // Omitted when empty: `encodeExecute` throws on an empty bumps array.
      ...(options?.ephemeralSignerBumps && options.ephemeralSignerBumps.length > 0
        ? { ephemeralSignerBumps: options.ephemeralSignerBumps }
        : {}),
    }
  }

  /**
   * `secondLeg` is another delivery route (the relay) started in `send()`; the first terminal answer wins. When
   * present, the popup may die mid-flow without failing it.
   */
  private beginSign<R, O = void, M extends SDKSignTransactionMessage | SDKSignMessageMessage = SDKSignTransactionMessage | SDKSignMessageMessage>(
    path: string,
    buildMessage: (id: string, data: Uint8Array, options?: O) => M,
    parseSuccess: (msg: Extract<PopupMessage, { type: 'SIGN_SUCCESS' }>) => R,
    secondLeg?: (
      message: M,
      settle: (outcome: { result: R } | { error: Error }) => void,
    ) => () => void,
  ): { send: (data: Uint8Array, options?: O) => Promise<R>; cancel: (reason?: string) => void } {
    const id = this.popup.generateId()

    let sendCalled = false
    let pending: PendingReply<R> | null = null
    let disposeSecondLeg: (() => void) | null = null

    const session = new PopupSession(this.popup)
    const cleanup = () => {
      if (session.closed) return
      if (disposeSecondLeg !== null) {
        disposeSecondLeg()
        disposeSecondLeg = null
      }
      session.dispose()
    }

    session.listen(() => id, (msg) => {
      if (msg.type === 'SIGN_SUCCESS') {
        if (pending) {
          try {
            pending.resolve(parseSuccess(msg))
          } catch (err) {
            pending.reject(err instanceof Error ? err : new Error(String(err)))
          }
        }
        cleanup()
      } else if (msg.type === 'ERROR') {
        pending?.reject(popupError(msg.payload))
        cleanup()
      }
    })

    session.open(path)

    // With a second leg, no close watchdog: iOS taking the URL over kills or blanks the popup, which is not a user
    // rejection.
    if (!secondLeg) {
      session.watchClose(() => {
        pending?.reject(new SoulPassError('POPUP_CLOSED', 'user closed the wallet window'))
        cleanup()
      })
    }

    return {
      send: (data: Uint8Array, options?: O) => {
        if (sendCalled) {
          return Promise.reject(new SoulPassError('SESSION_USED', 'Session already used — beginSign is single-shot'))
        }
        sendCalled = true
        if (session.closed) {
          return Promise.reject(new SoulPassError('CANCELLED', 'session was cancelled before send'))
        }
        return new Promise<R>((resolve, reject) => {
          pending = { resolve, reject }
          const message = buildMessage(id, data, options)
          try {
            session.send(message)
          } catch (err) {
            // With a second leg a dead popup must not reject; that leg is the flow now.
            if (!secondLeg) throw err
          }
          if (secondLeg) {
            disposeSecondLeg = secondLeg(message, (outcome) => {
              if (session.closed) return
              if ('error' in outcome) {
                pending?.reject(outcome.error)
              } else {
                pending?.resolve(outcome.result)
              }
              cleanup()
            })
          }
        })
      },
      cancel: (reason?: string) => {
        if (session.closed) return
        if (pending) {
          pending.reject(new SoulPassError('CANCELLED', reason ?? 'session cancelled'))
        }
        cleanup()
      },
    }
  }

  /**
   * Returns a disposer. Unless the relay already gave the terminal answer, disposing cancels the mailbox so the app
   * cannot claim an abandoned request.
   */
  private startRelayLeg(
    channelId: string,
    payload: SDKSignTransactionMessage['payload'],
    settle: (outcome: { result: { signature: string } } | { error: Error }) => void,
  ): () => void {
    const abort = new AbortController()
    let open = false

    // Poll only after the payload lands: a GET racing the POST that creates the channel only returns `pending`. If
    // the PUT failed no app can answer, so skip polling.
    void (async () => {
      const delivered = await this.signChannel.putPayload(channelId, payload)
      if (!delivered) return
      if (abort.signal.aborted) {
        void this.signChannel.cancel(channelId)
        return
      }
      open = true
      let result
      try {
        result = await this.signChannel.pollResult(channelId, { signal: abort.signal })
      } catch {
        return
      }
      open = false
      settle(outcomeOf(result))
    })()

    // Ask the relay to close the mailbox instead of just giving up: if the app committed first the transaction is
    // landing, and reporting a timeout would invite a retry.
    let grace: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(async () => {
      if (!open) {
        settle({ error: new SoulPassError('TIMEOUT', 'no signer responded') })
        return
      }
      open = false // the relay answers this cancel once; the disposer must not send another
      const answer = await this.signChannel.cancel(channelId)
      if (answer?.status === 'committed') {
        grace = setTimeout(() => settle({
          error: new SoulPassError('SIGN_FAILED', 'the app submitted this transaction but its result never arrived — check the chain before retrying'),
        }), SIGN_CHANNEL_COMMITTED_GRACE_MS)
        return
      }
      settle(answer && answer.status !== 'cancelled'
        ? outcomeOf(answer)
        : { error: new SoulPassError('TIMEOUT', 'no signer responded') })
    }, SIGN_CHANNEL_TIMEOUT_MS)

    return () => {
      abort.abort()
      clearTimeout(deadline)
      clearTimeout(grace)
      if (open) void this.signChannel.cancel(channelId)
    }
  }

  private emit(event: EventType, ...args: any[]): void {
    this.events.get(event)?.forEach(handler => handler(...args))
  }
}

function outcomeOf(result: SignChannelResult): { result: { signature: string } } | { error: Error } {
  if (result.status === 'completed') {
    // A v2 transaction is known by its message hash (64 hex), a v1 one by its first signature.
    const { signature } = result
    return isBase58Signature(signature) || (typeof signature === 'string' && /^[0-9a-f]{64}$/.test(signature))
      ? { result: { signature } }
      : { error: new SoulPassError('PROTOCOL_ERROR', 'relay answered completed without a valid transaction signature') }
  }
  if (result.status === 'cancelled') return { error: new SoulPassError('USER_REJECTED', 'cancelled in app') }
  return { error: new SoulPassError('SIGN_FAILED', result.message ?? 'app signer failed') }
}

