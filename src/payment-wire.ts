/**
 * Payment types that cross the SDK ↔ popup boundary; no runtime code beyond the status lists, so `./types` stays
 * peer-dependency-free.
 */

/** Integer money amount; `value` is in the currency's smallest unit. */
export interface PaymentAmount {
  value: string
  decimals: number
  currency: string
}

export const PAYMENT_INTENT_PENDING_STATUSES = [
  'requires_confirmation',
  'processing',
] as const
export const PAYMENT_INTENT_TERMINAL_STATUSES = [
  'succeeded',
  'failed',
  'cancelled',
  'expired',
  'refunded',
] as const

export type PaymentIntentStatus =
  | (typeof PAYMENT_INTENT_PENDING_STATUSES)[number]
  | (typeof PAYMENT_INTENT_TERMINAL_STATUSES)[number]

export interface PaymentMerchant {
  id: string
  name: string
  domain?: string | null
  orderId?: string | null
}

export interface PaymentProtocolFee {
  basisPoints: number
  amount: PaymentAmount
  /** Null only when the frozen fee amount is zero. */
  recipient?: string | null
}

export interface PaymentSettlementOption {
  id: string
  rail: string
  network: string
  chainType: string
  chainId: string
  assetAddress: string
  /** Gross purchase price, excluding any separately configured user relay fee. */
  amount: PaymentAmount
  /** Net amount transferred to the merchant after the included protocol fee. */
  merchantReceives: PaymentAmount
  protocolFee: PaymentProtocolFee
  recipient: string
}

export interface PaymentFailure {
  code: string
  reason: string
}

/** Canonical server-owned payment state. */
export interface PaymentIntent {
  id: string
  status: PaymentIntentStatus
  presentment: PaymentAmount
  settlementOptions: readonly PaymentSettlementOption[]
  /** Set only after one option has been prepared and locked to an attempt. */
  settlement?: PaymentSettlementOption | null
  merchant: PaymentMerchant
  createdAt: string
  expiresAt?: string | null
  confirmedAt?: string | null
  transactionId?: string | null
  failure?: PaymentFailure | null
  metadata?: Readonly<Record<string, string>> | null
}

export interface SolanaMachineWalletExecution {
  kind: 'solana_machine_wallet_transfer'
  protocol: 'solana_machine_wallet_execute_v1'
  network: string
  account: string
  paymentReference: string
  mint: string
  recipient: string
  amount: string
  protocolFeeRecipient?: string | null
  protocolFeeAmount: string
  decimals: number
  submissionPath: '/v1/wallet/solana/tx/submit'
}

export interface EvmPaymentCall {
  target: string
  value: string
  data: string
}

/** EIP-7702 MachineAccount execution; deliberately not an ERC-4337 UserOperation. */
export interface EvmMachineAccountExecution {
  kind: 'evm_machine_account_batch'
  protocol: 'machine_account_execute_batch_with_signature_v1'
  network: string
  chainId: string
  account: string
  paymentReference: string
  calls: readonly EvmPaymentCall[]
  submissionPath: '/v1/wallet/evm/submit'
}

export type PaymentExecution =
  | SolanaMachineWalletExecution
  | EvmMachineAccountExecution

/** `availableAmount` is in the option asset's smallest unit. */
export interface PaymentAccount {
  settlementOptionId: string
  payerAddress: string
  availableAmount: string
}

export interface PaymentAuthorizationSession {
  /**
   * `displayToken` is required: the wallet renders the intent fetched with it and treats `intent` as a first-paint
   * hint. Never log it or put it in a URL.
   */
  getPaymentAccounts(
    intent: PaymentIntent,
    displayToken: string,
  ): Promise<readonly PaymentAccount[]>
  /** Advisory progress notice; optional for `PaymentWallet` implementations. */
  notifyPreparing?(settlementOptionId: string): void
  /**
   * Reject with `USER_REJECTED` only when the payer declined before any signature existed; the client treats every
   * other rejection as `PAYMENT_STATUS_UNKNOWN`.
   */
  execute(execution: PaymentExecution): Promise<{ transactionId: string }>
  cancel(reason?: string): void
}
