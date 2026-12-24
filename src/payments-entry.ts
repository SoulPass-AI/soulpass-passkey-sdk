export { SoulPassPayments, selectSettlementAccount } from './payments/client'
export { createSoulPassPayments } from './payments/factory'
export type { CreateSoulPassPaymentsConfig } from './payments/factory'
export { HttpPaymentIntentProvider } from './payments/http-provider'
export { PaymentError, isPaymentError } from './payments/errors'
export type { PaymentErrorCode } from './payments/errors'
// A payment can also reject with wallet-side codes, so the base guard is exported too.
export { SoulPassError, isSoulPassError } from './errors'
export type { SoulPassErrorCode, SoulPassErrorContext } from './errors'
export type {
  CompletePaymentInput,
  CreatedPaymentIntent,
  CreateDirectPaymentInput,
  DirectPaymentInput,
  BeginPaymentOptions,
  EvmMachineAccountExecution,
  EvmPaymentCall,
  HttpPaymentIntentProviderConfig,
  PaymentAmount,
  PaymentAccount,
  PaymentAuthorizationSession,
  PaymentConfirmationSession,
  PaymentIntent,
  PaymentIntentProvider,
  PaymentIntentStatus,
  PaymentExecution,
  PaymentFailure,
  PaymentMerchant,
  PaymentProtocolFee,
  PaymentFetch,
  PaymentResult,
  PaymentSettlementOption,
  PaymentWallet,
  PreparedPayment,
  PreparePaymentInput,
  RetrievedPaymentIntent,
  SolanaMachineWalletExecution,
  SoulPassPaymentsConfig,
} from './payments/types'
export {
  verifyPaymentWebhook,
  assertPaymentWebhookMatchesOrder,
  PaymentWebhookError,
} from './payments/webhook'
export type {
  ExpectedPaymentOrder,
  PaymentWebhookEvent,
  PaymentWebhookFailureReason,
  PaymentWebhookKey,
  PaymentWebhookPaymentIntent,
  VerifyPaymentWebhookInput,
} from './payments/webhook'
