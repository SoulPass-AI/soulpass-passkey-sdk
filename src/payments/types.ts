import type {
  PaymentAuthorizationSession,
  PaymentIntent,
  PaymentExecution,
  PaymentSettlementOption,
} from '../payment-wire'

export type {
  EvmMachineAccountExecution,
  EvmPaymentCall,
  PaymentAccount,
  PaymentAmount,
  PaymentAuthorizationSession,
  PaymentExecution,
  PaymentFailure,
  PaymentIntent,
  PaymentIntentStatus,
  PaymentMerchant,
  PaymentProtocolFee,
  PaymentSettlementOption,
  SolanaMachineWalletExecution,
} from '../payment-wire'
export {
  PAYMENT_INTENT_PENDING_STATUSES,
  PAYMENT_INTENT_TERMINAL_STATUSES,
} from '../payment-wire'

export interface PreparedPayment {
  paymentIntent: PaymentIntent
  attemptId: string
  execution: PaymentExecution
}

export interface PreparePaymentInput {
  settlementOptionId: string
  payerAddress: string
}

export interface CompletePaymentInput {
  clientSecret: string
  paymentIntentId: string
  attemptId: string
  transactionId: string
}

export interface CreateDirectPaymentInput {
  idempotencyKey: string
  /** Human decimal price, e.g. `"10.50"`. */
  amount: string
  currency: string
  settlementOptions: readonly { network: string; recipient: string }[]
  reference?: string
  metadata?: Readonly<Record<string, string>>
  expiresInSeconds?: number
  webhookUrl?: string
}

export interface CreatedPaymentIntent {
  paymentIntent: PaymentIntent
  clientSecret: string
  /** Display-scoped capability (`pdt_…`) for the wallet popup. Never log it or put it in a URL. */
  displayToken: string
}

export interface RetrievedPaymentIntent {
  paymentIntent: PaymentIntent
  displayToken: string
}

export interface PaymentIntentProvider {
  createDirect(input: CreateDirectPaymentInput): Promise<CreatedPaymentIntent>
  retrieve(clientSecret: string): Promise<RetrievedPaymentIntent>
  prepare(clientSecret: string, input: PreparePaymentInput): Promise<PreparedPayment>
  complete(input: CompletePaymentInput): Promise<PaymentIntent>
}

/** The wallet owns balance discovery, passkey authorization and submission. */
export interface PaymentWallet {
  beginPaymentAuthorization(): PaymentAuthorizationSession
}

export interface SoulPassPaymentsConfig {
  wallet: PaymentWallet
  provider: PaymentIntentProvider
  preferredNetworks?: readonly string[]
  confirmationTimeoutMs?: number
  confirmationPollIntervalMs?: number
}

/** Family recipients are expanded over `networks`; an exact network key overrides its family. */
export interface DirectPaymentInput {
  amount: string
  currency?: string
  recipients: Readonly<Record<string, string | undefined>> & {
    solana?: string
    evm?: string
  }
  /** Defaults to Solana plus every current Swift-compatible EVM mainnet. */
  networks?: readonly string[]
  reference?: string
  metadata?: Readonly<Record<string, string>>
  expiresInSeconds?: number
  /**
   * HTTPS endpoint on the checkout page's domain, notified when the payment reaches a terminal state; set it when
   * fulfilment matters, since the payer may close the tab. A signed event may describe someone else's payment: run
   * `verifyPaymentWebhook`, then `assertPaymentWebhookMatchesOrder`.
   */
  webhookUrl?: string
}

export interface BeginPaymentOptions {
  settlementOptionId?: string
}

export type PaymentFetch = typeof fetch

export interface HttpPaymentIntentProviderConfig {
  /** Includes the API version, e.g. `https://pay.example.com/v1`. */
  baseUrl: string
  fetch?: PaymentFetch
  headers?: Readonly<Record<string, string>>
}

export interface PaymentResult {
  intent: PaymentIntent & { status: 'succeeded' }
  transactionId: string
  attemptId: string
  settlement: PaymentSettlementOption
}

export interface PaymentConfirmationSession {
  confirm(): Promise<PaymentResult>
  cancel(reason?: string): void
}
