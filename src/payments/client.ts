import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, randomBytes } from '@noble/hashes/utils'
import { SoulPassError, isSoulPassError } from '../errors'
import { decimalToAtomic, sameAddress } from './amount'
import { PaymentError, isPaymentError } from './errors'
import {
  PAYMENT_INTENT_PENDING_STATUSES,
  PAYMENT_INTENT_TERMINAL_STATUSES,
} from './types'
import type {
  BeginPaymentOptions,
  DirectPaymentInput,
  PaymentAccount,
  PaymentAuthorizationSession,
  PaymentAmount,
  PaymentConfirmationSession,
  PaymentExecution,
  PaymentIntent,
  PaymentIntentProvider,
  PaymentResult,
  PaymentSettlementOption,
  PaymentWallet,
  PreparedPayment,
  SoulPassPaymentsConfig,
} from './types'

const PAYMENT_INTENT_STATUSES: ReadonlySet<string> = new Set<string>([
  ...PAYMENT_INTENT_PENDING_STATUSES,
  ...PAYMENT_INTENT_TERMINAL_STATUSES,
])
const TERMINAL_STATUSES: ReadonlySet<string> = new Set<string>(
  PAYMENT_INTENT_TERMINAL_STATUSES,
)

const DEFAULT_DIRECT_NETWORKS = [
  'SOLANA', 'BASE', 'ETHEREUM', 'BSC', 'POLYGON', 'ARBITRUM', 'HYPEREVM', 'ROBINHOOD',
] as const
const DIRECT_SECRET_STORAGE_PREFIX = 'soulpass_direct_payment_v2:'

interface DirectPaymentCapability {
  clientSecret: string
  displayToken: string
}

export class SoulPassPayments {
  private readonly wallet: PaymentWallet
  private readonly provider: PaymentIntentProvider
  private readonly preferredNetworks: readonly string[]
  private readonly confirmationTimeoutMs: number
  private readonly confirmationPollIntervalMs: number
  private readonly directSecrets = new Map<string, DirectPaymentCapability>()
  /**
   * One checkout at a time: two sessions would share one PopupManager, whose last listener wins, silently losing the
   * first one's replies.
   */
  private activeSession: symbol | null = null
  private salt: string | null = null

  constructor(config: SoulPassPaymentsConfig) {
    this.wallet = config.wallet
    this.provider = config.provider
    this.preferredNetworks = (config.preferredNetworks ?? []).map((network) =>
      network.toUpperCase(),
    )
    this.confirmationTimeoutMs = config.confirmationTimeoutMs ?? 90_000
    this.confirmationPollIntervalMs = config.confirmationPollIntervalMs ?? 1_500
  }

  async retrievePayment(clientSecret: string): Promise<PaymentIntent> {
    assertClientSecret(clientSecret)
    const retrieved = await this.provider.retrieve(clientSecret)
    assertRetrievedPayment(retrieved)
    return retrieved.paymentIntent
  }

  /**
   * Recovers canonical state after `pay()` reports PAYMENT_STATUS_UNKNOWN, including after a reload in the same tab.
   */
  async retrieveDirectPayment(paymentIntentId: string): Promise<PaymentIntent> {
    assertPaymentIntentId(paymentIntentId)
    const capability = this.readDirectSecret(paymentIntentId)
    if (!capability) {
      throw new PaymentError(
        'INVALID_CLIENT_SECRET',
        'No direct-payment recovery capability exists in this browser tab.',
        { paymentIntentId },
      )
    }
    const intent = await this.retrievePayment(capability.clientSecret)
    if (isTerminal(intent.status)) this.forgetDirectSecret(paymentIntentId)
    return intent
  }

  /**
   * One-call checkout. Call synchronously from a user gesture; resolves only after canonical on-chain verification
   * says `succeeded`.
   */
  async pay(input: DirectPaymentInput): Promise<PaymentResult> {
    const direct = normalizeDirectPayment(input)
    const { authorization, release } = this.withSessionSlot((release) => ({
      authorization: this.wallet.beginPaymentAuthorization(),
      release,
    }))
    let created
    try {
      const idempotencyKey = generateIdempotencyKey(() => this.idempotencySalt(), direct.reference)
      created = await this.provider.createDirect({ ...direct, idempotencyKey })
      assertPaymentIntent(created.paymentIntent)
      assertIntentMatchesDirectInput(created.paymentIntent, direct, direct.reference ?? idempotencyKey)
      assertClientSecret(created.clientSecret)
      assertDisplayToken(created.displayToken)
      this.rememberDirectSecret(created.paymentIntent.id, {
        clientSecret: created.clientSecret,
        displayToken: created.displayToken,
      })
    } catch (err) {
      release()
      authorization.cancel('direct payment creation failed')
      throw normalizePreparationError(err)
    }
    try {
      const result = await this.paymentSession(
        created.clientSecret,
        authorization,
        release,
        {},
        { intent: created.paymentIntent, displayToken: created.displayToken },
      ).confirm()
      this.forgetDirectSecret(created.paymentIntent.id)
      return result
    } catch (err) {
      if (!isPaymentError(err) || err.code !== 'PAYMENT_STATUS_UNKNOWN') {
        this.forgetDirectSecret(created.paymentIntent.id)
      }
      throw err
    }
  }

  private idempotencySalt(): string {
    this.salt ??= readOrCreateIdempotencySalt()
    return this.salt
  }

  private rememberDirectSecret(
    paymentIntentId: string,
    capability: DirectPaymentCapability,
  ): void {
    this.directSecrets.set(paymentIntentId, capability)
    try {
      globalThis.sessionStorage?.setItem(
        `${DIRECT_SECRET_STORAGE_PREFIX}${paymentIntentId}`,
        JSON.stringify(capability),
      )
    } catch {
    }
  }

  private readDirectSecret(paymentIntentId: string): DirectPaymentCapability | null {
    const memory = this.directSecrets.get(paymentIntentId)
    if (memory) return memory
    try {
      const stored = globalThis.sessionStorage?.getItem(
        `${DIRECT_SECRET_STORAGE_PREFIX}${paymentIntentId}`,
      )
      if (stored) {
        const parsed = JSON.parse(stored) as DirectPaymentCapability
        assertClientSecret(parsed.clientSecret)
        assertDisplayToken(parsed.displayToken)
        const capability = {
          clientSecret: parsed.clientSecret,
          displayToken: parsed.displayToken,
        }
        this.directSecrets.set(paymentIntentId, capability)
        return capability
      }
    } catch {
    }
    return null
  }

  private forgetDirectSecret(paymentIntentId: string): void {
    this.directSecrets.delete(paymentIntentId)
    try {
      globalThis.sessionStorage?.removeItem(`${DIRECT_SECRET_STORAGE_PREFIX}${paymentIntentId}`)
    } catch {
    }
  }

  /**
   * Opens the wallet popup synchronously (call from a user gesture); retrieval, balance discovery and route
   * preparation start in `confirm()`.
   */
  beginPayment(
    clientSecret: string,
    options: BeginPaymentOptions = {},
  ): PaymentConfirmationSession {
    assertClientSecret(clientSecret)
    return this.withSessionSlot((release) =>
      this.paymentSession(clientSecret, this.wallet.beginPaymentAuthorization(), release, options),
    )
  }

  /**
   * Runs `open` under the single-flight slot; throws PAYMENT_IN_PROGRESS if a checkout is in flight, and releases the
   * slot if `open` throws.
   */
  private withSessionSlot<T>(open: (release: () => void) => T): T {
    if (this.activeSession !== null) {
      throw new PaymentError(
        'PAYMENT_IN_PROGRESS',
        'Another payment is already in flight on this client. Await or cancel it before starting a new checkout.',
      )
    }
    const owner = Symbol('payment session')
    this.activeSession = owner
    // A cancelled session can finish late, after a new checkout started; it must release only its own reservation.
    const release = () => {
      if (this.activeSession === owner) this.activeSession = null
    }
    try {
      return open(release)
    } catch (err) {
      release()
      throw err
    }
  }

  private paymentSession(
    clientSecret: string,
    authorization: PaymentAuthorizationSession,
    release: () => void,
    options: BeginPaymentOptions = {},
    /** Skips one retrieve for a freshly created intent. Absent for beginPayment(), whose intent may have moved. */
    seed?: { intent: PaymentIntent; displayToken: string },
  ): PaymentConfirmationSession {
    let state: 'open' | 'confirming' | 'settled' | 'cancelled' = 'open'
    // A function, because cancel() can flip `state` during an await and TypeScript's narrowing cannot see it.
    const sessionWasCancelled = () => state === 'cancelled'

    // A cancelled session's late request still settles here; it must not relabel the cancellation.
    const settle = () => {
      if (state === 'confirming') state = 'settled'
      release()
    }

    const cancel = (reason?: string) => {
      if (state === 'settled' || state === 'cancelled') return
      state = 'cancelled'
      release()
      authorization.cancel(reason ?? 'payment session cancelled')
    }

    return {
      confirm: async (): Promise<PaymentResult> => {
        if (state === 'cancelled') {
          throw new SoulPassError(
            'CANCELLED',
            'Payment session was cancelled before confirmation.',
          )
        }
        if (state !== 'open') {
          throw new SoulPassError(
            'SESSION_USED',
            'Payment sessions are single-shot. Retrieve the PaymentIntent before retrying.',
          )
        }
        state = 'confirming'

        let prepared: PreparedPayment
        let selected: { option: PaymentSettlementOption; account: PaymentAccount }
        try {
          let intent = seed?.intent
          let displayToken = seed?.displayToken
          if (intent === undefined || displayToken === undefined) {
            const retrieved = await this.provider.retrieve(clientSecret)
            assertRetrievedPayment(retrieved)
            intent = retrieved.paymentIntent
            displayToken = retrieved.displayToken
          }
          assertPayable(intent)
          const accounts = await authorization.getPaymentAccounts(intent, displayToken)
          selected = selectSettlementAccount(
            intent.settlementOptions,
            accounts,
            this.preferredNetworks,
            options.settlementOptionId,
          )
          authorization.notifyPreparing?.(selected.option.id)
          prepared = await this.provider.prepare(clientSecret, {
            settlementOptionId: selected.option.id,
            payerAddress: selected.account.payerAddress,
          })
          assertPreparedPayment(prepared)
          assertPayable(prepared.paymentIntent)
          if (prepared.paymentIntent.id !== intent.id) {
            throw new PaymentError(
              'PAYMENT_INTENT_INVALID',
              'Payment provider prepared a different PaymentIntent.',
              { paymentIntentId: intent.id },
            )
          }
          // The option checked above, not merely its id: in direct mode it is bound to the merchant's request.
          const locked = prepared.paymentIntent.settlement
          if (locked?.id !== selected.option.id
            || locked.network !== selected.option.network
            || locked.assetAddress !== selected.option.assetAddress
            || locked.recipient !== selected.option.recipient
            || !sameAmount(locked.amount, selected.option.amount)) {
            throw new PaymentError(
              'PAYMENT_INTENT_INVALID',
              'Payment provider prepared a different settlement option.',
              { paymentIntentId: intent.id },
            )
          }
          if (sessionWasCancelled()) {
            throw new SoulPassError(
              'CANCELLED',
              'Payment session was cancelled during preparation.',
              { paymentIntentId: intent.id },
            )
          }
        } catch (err) {
          settle()
          authorization.cancel('payment preparation failed')
          throw normalizePreparationError(err)
        }

        let transactionId: string
        try {
          const result = await authorization.execute(prepared.execution)
          transactionId = result.transactionId
          if (typeof transactionId !== 'string' || transactionId.length === 0) {
            throw new PaymentError(
              'PAYMENT_AUTHORIZATION_FAILED',
              'Wallet returned no transaction identifier.',
              { paymentIntentId: prepared.paymentIntent.id },
            )
          }
        } catch (err) {
          settle()
          // From execute() on the wallet may have broadcast. Only USER_REJECTED, sent before any signature exists,
          // proves nothing moved; every other ending is PAYMENT_STATUS_UNKNOWN and not retryable.
          if (isSoulPassError(err) && err.code === 'USER_REJECTED') throw err
          throw new PaymentError(
            'PAYMENT_STATUS_UNKNOWN',
            'The wallet did not confirm the payment' +
              `${err instanceof Error ? ` (${err.message})` : ''}. ` +
              'Funds may have moved — retrieve the PaymentIntent before retrying.',
            { paymentIntentId: prepared.paymentIntent.id, retryable: false, cause: err },
          )
        }

        try {
          const submitted = await this.provider.complete({
            clientSecret,
            paymentIntentId: prepared.paymentIntent.id,
            attemptId: prepared.attemptId,
            transactionId,
          })
          assertPaymentIntent(submitted)
          if (submitted.id !== prepared.paymentIntent.id) {
            throw new PaymentError(
              'PAYMENT_INTENT_INVALID',
              'Payment provider completed a different PaymentIntent.',
              { paymentIntentId: prepared.paymentIntent.id },
            )
          }
          const intent = await this.waitForSuccess(clientSecret, submitted, transactionId)
          settle()
          return {
            intent,
            transactionId,
            attemptId: prepared.attemptId,
            settlement: selected.option,
          }
        } catch (err) {
          settle()
          if (isPaymentError(err) && err.code === 'PAYMENT_FAILED') throw err
          // Not retryable: a transaction id exists, so value may have moved and retrying pay() could charge twice.
          throw new PaymentError(
            'PAYMENT_STATUS_UNKNOWN',
            'The transaction was submitted, but payment reconciliation did not finish. Retrieve this PaymentIntent — do not create a second payment.',
            {
              paymentIntentId: prepared.paymentIntent.id,
              transactionId,
              retryable: false,
              cause: err,
            },
          )
        }
      },
      cancel,
    }
  }

  private async waitForSuccess(
    clientSecret: string,
    initial: PaymentIntent,
    transactionId: string,
  ): Promise<PaymentIntent & { status: 'succeeded' }> {
    const deadline = Date.now() + this.confirmationTimeoutMs
    let intent = initial
    for (;;) {
      if (intent.status === 'succeeded') {
        return intent as PaymentIntent & { status: 'succeeded' }
      }
      if (isTerminal(intent.status)) {
        throw new PaymentError(
          'PAYMENT_FAILED',
          intent.failure?.reason ?? `Payment ended in status ${intent.status}.`,
          { paymentIntentId: intent.id, transactionId },
        )
      }
      if (Date.now() >= deadline) {
        // A transaction id exists, so never retryable.
        throw new PaymentError(
          'PAYMENT_STATUS_UNKNOWN',
          'The transaction was submitted, but on-chain confirmation is still pending. Retrieve this PaymentIntent — do not create a second payment.',
          { paymentIntentId: intent.id, transactionId, retryable: false },
        )
      }
      await delay(this.confirmationPollIntervalMs)
      const retrieved = await this.provider.retrieve(clientSecret)
      assertRetrievedPayment(retrieved)
      intent = retrieved.paymentIntent
    }
  }
}

/** Deterministic: explicit override, then Solana, configured preferences, and the merchant's option order. */
export function selectSettlementAccount(
  options: readonly PaymentSettlementOption[],
  accounts: readonly PaymentAccount[],
  preferredNetworks: readonly string[] = [],
  settlementOptionId?: string,
): { option: PaymentSettlementOption; account: PaymentAccount } {
  const optionById = new Map(options.map((option) => [option.id, option]))
  const spendable = accounts.flatMap((account) => {
    const option = optionById.get(account.settlementOptionId)
    if (!option || !isNonNegativeInteger(account.availableAmount)) return []
    if (typeof account.payerAddress !== 'string' || account.payerAddress.length === 0) return []
    return BigInt(account.availableAmount) >= BigInt(option.amount.value)
      ? [{ option, account }]
      : []
  })

  if (settlementOptionId) {
    const explicit = spendable.find(({ option }) => option.id === settlementOptionId)
    if (explicit) return explicit
    if (!optionById.has(settlementOptionId)) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        'Requested settlement option does not belong to this PaymentIntent.',
      )
    }
    throw new PaymentError(
      'PAYMENT_INSUFFICIENT_FUNDS',
      'The selected network does not have enough stablecoin balance.',
    )
  }

  const preference = new Map(
    preferredNetworks.map((network, index) => [network.toUpperCase(), index]),
  )
  const optionOrder = new Map(options.map((option, index) => [option.id, index]))
  spendable.sort((left, right) => {
    const leftSolana = left.option.rail === 'solana_spl' ? 0 : 1
    const rightSolana = right.option.rail === 'solana_spl' ? 0 : 1
    if (leftSolana !== rightSolana) return leftSolana - rightSolana
    const leftPreferred = preference.get(left.option.network.toUpperCase()) ?? Number.MAX_SAFE_INTEGER
    const rightPreferred = preference.get(right.option.network.toUpperCase()) ?? Number.MAX_SAFE_INTEGER
    if (leftPreferred !== rightPreferred) return leftPreferred - rightPreferred
    return (optionOrder.get(left.option.id) ?? 0) - (optionOrder.get(right.option.id) ?? 0)
  })
  const selected = spendable[0]
  if (!selected) {
    throw new PaymentError(
      'PAYMENT_INSUFFICIENT_FUNDS',
      'No accepted network has enough stablecoin balance for this payment.',
    )
  }
  return selected
}

function assertClientSecret(clientSecret: string): void {
  if (typeof clientSecret !== 'string' || clientSecret.trim().length < 8) {
    throw new PaymentError('INVALID_CLIENT_SECRET', 'Payment client secret is missing or malformed.')
  }
}

/** The wallet fails a checkout without a display token; catch it here as a typed error. */
function assertDisplayToken(displayToken: string): void {
  if (typeof displayToken !== 'string' || displayToken.trim().length === 0) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'Payment API did not return a display token for this PaymentIntent.',
    )
  }
}

function assertRetrievedPayment(retrieved: {
  paymentIntent: PaymentIntent
  displayToken: string
}): void {
  if (!retrieved || typeof retrieved !== 'object') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment API returned no PaymentIntent.')
  }
  assertPaymentIntent(retrieved.paymentIntent)
  assertDisplayToken(retrieved.displayToken)
}

function assertPaymentIntentId(paymentIntentId: string): void {
  if (typeof paymentIntentId !== 'string' || !/^pi_[A-Za-z0-9_-]{1,64}$/.test(paymentIntentId)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent id is malformed.')
  }
}

function assertMoney(amount: PaymentAmount, field: string, allowZero = false): void {
  const valuePattern = allowZero ? /^\d+$/ : /^[1-9]\d*$/
  if (!amount || typeof amount !== 'object' || !valuePattern.test(amount.value)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', `${field}.value must be a positive integer string.`)
  }
  if (!Number.isInteger(amount.decimals) || amount.decimals < 0 || amount.decimals > 18) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', `${field}.decimals must be an integer between 0 and 18.`)
  }
  if (typeof amount.currency !== 'string' || !/^[A-Z0-9]{2,12}$/.test(amount.currency)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', `${field}.currency must be an uppercase asset code.`)
  }
}

function assertPaymentIntent(intent: PaymentIntent): void {
  if (!intent || typeof intent !== 'object') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent id is missing.')
  }
  assertPaymentIntentId(intent.id)
  if (!PAYMENT_INTENT_STATUSES.has(intent.status)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', `Unknown PaymentIntent status: ${String(intent.status)}`, {
      paymentIntentId: intent.id,
    })
  }
  assertMoney(intent.presentment, 'presentment')
  if (!Array.isArray(intent.settlementOptions) || intent.settlementOptions.length === 0) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent has no settlement options.', {
      paymentIntentId: intent.id,
    })
  }
  const ids = new Set<string>()
  for (const option of intent.settlementOptions) {
    assertSettlementOption(option, intent.id)
    if (!sameAmount(intent.presentment, option.amount)) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        'Settlement option gross amount does not match the checkout price.',
        { paymentIntentId: intent.id },
      )
    }
    if (ids.has(option.id)) {
      throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent has duplicate settlement options.', {
        paymentIntentId: intent.id,
      })
    }
    ids.add(option.id)
  }
  if (intent.settlement) {
    assertSettlementOption(intent.settlement, intent.id)
    if (!ids.has(intent.settlement.id)) {
      throw new PaymentError('PAYMENT_INTENT_INVALID', 'Selected settlement is not one of the offered options.', {
        paymentIntentId: intent.id,
      })
    }
  }
  if (!intent.merchant?.id || !intent.merchant.name) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent merchant identity is missing.', {
      paymentIntentId: intent.id,
    })
  }
  if (!isIsoDate(intent.createdAt) || (intent.expiresAt && !isIsoDate(intent.expiresAt))) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'PaymentIntent timestamps are invalid.', {
      paymentIntentId: intent.id,
    })
  }
}

function assertSettlementOption(option: PaymentSettlementOption, paymentIntentId: string): void {
  assertMoney(option?.amount, 'settlementOption.amount')
  assertMoney(option?.merchantReceives, 'settlementOption.merchantReceives')
  assertMoney(option?.protocolFee?.amount, 'settlementOption.protocolFee.amount', true)
  if (!option?.id || !option.rail || !option.network || !option.chainType || !option.chainId) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Settlement option identity is incomplete.', {
      paymentIntentId,
    })
  }
  if (!option.assetAddress || !option.recipient) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Settlement option asset or recipient is missing.', {
      paymentIntentId,
    })
  }
  const fee = option.protocolFee
  if (!Number.isInteger(fee.basisPoints) || fee.basisPoints < 0) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Settlement option protocol fee rate is invalid.', {
      paymentIntentId,
    })
  }
  // `amount` and `merchantReceives` are shown side by side, so they must share a denomination.
  if (!sameMoney(option.amount, fee.amount)
    || !sameMoney(option.amount, option.merchantReceives)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Settlement option money units do not match.', {
      paymentIntentId,
    })
  }
  // Fee arithmetic and recipient rules are deliberately not re-checked: a compromised server satisfies them by
  // changing the fields together, and they would reject new fee models.
}

/**
 * Direct mode: the merchant's arguments are the only record of the order the server did not write, so an intent that
 * disagrees is refused before the wallet renders it.
 */
function assertIntentMatchesDirectInput(
  intent: PaymentIntent,
  direct: ReturnType<typeof normalizeDirectPayment>,
  orderId: string,
): void {
  function fail(what: string): never {
    throw new PaymentError('PAYMENT_INTENT_INVALID', `PaymentIntent ${what} does not match the payment request.`, {
      paymentIntentId: intent.id,
    })
  }
  if (intent.merchant.orderId !== orderId) fail('order reference')
  const { presentment } = intent
  const price = decimalToAtomic(direct.amount, presentment.decimals)
  if (presentment.currency !== direct.currency
    || price === null || BigInt(presentment.value) !== BigInt(price)) fail('price')
  const asked = new Map(direct.settlementOptions.map((o) => [o.network, o.recipient]))
  for (const option of intent.settlementOptions) {
    const recipient = asked.get(option.network)
    if (recipient === undefined) fail(`network ${option.network}`)
    if (!sameAddress(option.recipient, recipient)) fail(`recipient on ${option.network}`)
    if (!sameAmount(option.amount, presentment)) fail(`amount on ${option.network}`)
  }
}

function sameMoney(left: PaymentAmount, right: PaymentAmount): boolean {
  return left.decimals === right.decimals && left.currency === right.currency
}

function sameAmount(left: PaymentAmount, right: PaymentAmount): boolean {
  return left.value === right.value && sameMoney(left, right)
}

function assertPreparedPayment(prepared: PreparedPayment): void {
  if (!prepared || typeof prepared !== 'object') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment provider returned no preparation.')
  }
  assertPaymentIntent(prepared.paymentIntent)
  if (typeof prepared.attemptId !== 'string' || prepared.attemptId.length < 3) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Prepared payment attempt is missing.', {
      paymentIntentId: prepared.paymentIntent.id,
    })
  }
  assertExecution(prepared.execution, prepared.paymentIntent.id)
}

function assertExecution(execution: PaymentExecution, paymentIntentId: string): void {
  if (!execution || typeof execution !== 'object') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Prepared payment execution is missing.', {
      paymentIntentId,
    })
  }
  // An unknown rail is forwarded untouched: the popup may support one this SDK build predates.
  if (execution.kind === 'solana_machine_wallet_transfer') {
    if (
      execution.protocol !== 'solana_machine_wallet_execute_v1' ||
      !execution.mint ||
      !execution.recipient ||
      !/^\d+$/.test(execution.protocolFeeAmount)
    ) {
      throw new PaymentError('PAYMENT_INTENT_INVALID', 'Solana payment execution is invalid.', { paymentIntentId })
    }
    return
  }
  if (execution.kind === 'evm_machine_account_batch') {
    if (
      execution.protocol !== 'machine_account_execute_batch_with_signature_v1' ||
      !execution.chainId ||
      !Array.isArray(execution.calls) ||
      execution.calls.length === 0
    ) {
      throw new PaymentError('PAYMENT_INTENT_INVALID', 'EVM payment execution is invalid.', { paymentIntentId })
    }
  }
}

function assertPayable(intent: PaymentIntent): void {
  if (intent.expiresAt && Date.parse(intent.expiresAt) <= Date.now()) {
    throw new PaymentError('PAYMENT_INTENT_EXPIRED', 'PaymentIntent has expired. Create a new order before paying.', {
      paymentIntentId: intent.id,
    })
  }
  if (intent.status !== 'requires_confirmation') {
    throw new PaymentError('PAYMENT_INTENT_NOT_PAYABLE', `PaymentIntent cannot be paid from status ${intent.status}.`, {
      paymentIntentId: intent.id,
    })
  }
}

function normalizePreparationError(err: unknown): SoulPassError {
  if (isSoulPassError(err)) return err
  return new PaymentError(
    'PAYMENT_PREPARATION_FAILED',
    err instanceof Error ? err.message : 'Payment preparation failed.',
    { retryable: true, cause: err },
  )
}

function isIsoDate(value: string): boolean {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isNonNegativeInteger(value: string): boolean {
  return typeof value === 'string' && /^\d+$/.test(value)
}

function normalizeDirectPayment(input: DirectPaymentInput) {
  if (!input || typeof input !== 'object') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment input is required.')
  }
  if (input.currency !== undefined && typeof input.currency !== 'string') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment currency must be a string.')
  }
  const currency = (input.currency ?? 'USDC').trim().toUpperCase()
  const amount = assertDecimalAmount(input.amount)
  const recipients = normalizeRecipients(input.recipients)
  const settlementOptions = resolveSettlementOptions(input.networks, recipients)
  const reference = normalizeDirectReference(input.reference)
  const metadata = normalizeDirectMetadata(input.metadata)
  const expiresInSeconds = input.expiresInSeconds
  if (expiresInSeconds !== undefined
      && (!Number.isInteger(expiresInSeconds)
        || expiresInSeconds < 60
        || expiresInSeconds > 86_400)) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'expiresInSeconds must be an integer between 60 and 86400.',
    )
  }
  const webhookUrl = normalizeWebhookUrl(input.webhookUrl)
  return {
    amount,
    currency,
    settlementOptions,
    ...(reference ? { reference } : {}),
    ...(metadata ? { metadata } : {}),
    ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
    ...(webhookUrl ? { webhookUrl } : {}),
  }
}

/** Shape only; the server decides against the request Origin whether this URL is allowed. */
function normalizeWebhookUrl(value?: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment webhookUrl must be a string.')
  }
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > 2048) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'Payment webhookUrl must not exceed 2048 characters.',
    )
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment webhookUrl is not a valid URL.')
  }
  if (parsed.protocol !== 'https:') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment webhookUrl must use HTTPS.')
  }
  return trimmed
}

function normalizeRecipients(
  recipients: DirectPaymentInput['recipients'],
): ReadonlyMap<string, string> {
  if (!recipients || typeof recipients !== 'object' || Array.isArray(recipients)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment recipients are required.')
  }
  const normalized = new Map<string, string>()
  for (const [key, recipient] of Object.entries(recipients)) {
    if (recipient === undefined) continue
    if (typeof recipient !== 'string') {
      throw new PaymentError('PAYMENT_INTENT_INVALID', `Recipient for ${key} must be a string.`)
    }
    const address = recipient.trim()
    if (!address || address.length > 128) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        `Recipient for ${key} must contain 1-128 characters.`,
      )
    }
    normalized.set(key.toUpperCase(), address)
  }
  return normalized
}

/**
 * An exact network key wins over its family address; with no networks named, every default network whose family has
 * an address is offered.
 */
function resolveSettlementOptions(
  requested: DirectPaymentInput['networks'],
  recipients: ReadonlyMap<string, string>,
): { network: string; recipient: string }[] {
  const familyOnly = new Set(['SOLANA', 'EVM'])
  const exactNetworks = [...recipients.keys()].filter((key) => !familyOnly.has(key))
  const defaults = DEFAULT_DIRECT_NETWORKS.filter((network) =>
    network === 'SOLANA' ? recipients.has('SOLANA') : recipients.has('EVM'),
  )
  if (requested !== undefined && !Array.isArray(requested)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment networks must be an array.')
  }
  const networks = [...new Set((requested ?? [...exactNetworks, ...defaults]).map((network) => {
    if (typeof network !== 'string') {
      throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment network names must be strings.')
    }
    return network.toUpperCase()
  }))]
  if (networks.length === 0 || networks.length > 8) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'Direct payment requires between 1 and 8 settlement networks.',
    )
  }
  return networks.map((network) => {
    if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(network)) {
      throw new PaymentError('PAYMENT_INTENT_INVALID', `Invalid payment network: ${network}`)
    }
    const recipient = recipients.get(network)
      ?? recipients.get(network.startsWith('SOLANA') ? 'SOLANA' : 'EVM')
    if (!recipient) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        `No recipient was configured for ${network}.`,
      )
    }
    return { network, recipient }
  })
}

function normalizeDirectReference(value?: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment reference must be a string.')
  }
  const normalized = value.trim()
  if (normalized.length > 128) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'Payment reference must not exceed 128 characters.',
    )
  }
  return normalized || undefined
}

function normalizeDirectMetadata(
  value?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment metadata must be an object.')
  }
  const entries = Object.entries(value)
  if (entries.length > 50) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment metadata must not exceed 50 entries.')
  }
  const normalized: Record<string, string> = {}
  for (const [key, metadataValue] of entries) {
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(key)) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        'Payment metadata keys must contain 1-64 safe characters.',
      )
    }
    if (typeof metadataValue !== 'string' || metadataValue.length > 500) {
      throw new PaymentError(
        'PAYMENT_INTENT_INVALID',
        `Payment metadata value for ${key} must be a string of at most 500 characters.`,
      )
    }
    normalized[key] = metadataValue
  }
  return normalized
}

/** Shape only: the payment API resolves the decimal places per network. */
function assertDecimalAmount(value: string): string {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new PaymentError(
      'PAYMENT_INTENT_INVALID',
      'Payment amount must be a positive decimal string.',
    )
  }
  if (/^0(?:\.0*)?$/.test(value)) {
    throw new PaymentError('PAYMENT_INTENT_INVALID', 'Payment amount must be greater than zero.')
  }
  return value
}

/**
 * Per-browser salt in reference-derived idempotency keys. Without it an order id is guessable: anyone could
 * pre-create an intent under your key, and two shoppers with one reference would share a client secret.
 */
const DIRECT_IDEMPOTENCY_SALT_KEY = 'soulpass_direct_payment_salt_v1'
const SALT_PATTERN = /^[0-9a-f]{32}$/

/** A storage failure still yields one stable salt per client, which covers double-clicks. */
function readOrCreateIdempotencySalt(): string {
  try {
    const stored = globalThis.localStorage?.getItem(DIRECT_IDEMPOTENCY_SALT_KEY)
    if (stored && SALT_PATTERN.test(stored)) return stored
  } catch {
  }
  const fresh = bytesToHex(randomBytes(16))
  try {
    globalThis.localStorage?.setItem(DIRECT_IDEMPOTENCY_SALT_KEY, fresh)
  } catch {
  }
  return fresh
}

function generateIdempotencyKey(salt: () => string, reference?: string): string {
  if (reference) {
    // NUL separator so ("ab", "c") and ("a", "bc") cannot collide.
    const digest = sha256(new TextEncoder().encode(`${salt()}\u0000${reference}`))
    return `sdk_ref_${bytesToHex(digest.slice(0, 20))}`
  }
  return `sdk_${bytesToHex(randomBytes(16))}`
}

function isTerminal(status: PaymentIntent['status']): boolean {
  return TERMINAL_STATUSES.has(status)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
