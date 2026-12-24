/**
 * Every rejection from the integration surface carries {@link SoulPassError.code}; branch on it, not on the message.
 */

const SOULPASS_ERROR_CODE_LIST = [
  'USER_REJECTED', // user declined the request in the wallet popup or the app
  'PASSKEY_FAILED', // the WebAuthn passkey ceremony failed inside the wallet
  'NETWORK_ERROR', // wallet-side network failure (RPC, backend)
  'POPUP_CLOSED', // user closed the wallet window before answering
  'POPUP_BLOCKED', // window.open() blocked — ask the user to allow popups
  'CANCELLED', // the dApp cancelled the session via session.cancel()
  'SESSION_USED', // second send() on a single-shot session
  'SEND_IN_FLIGHT', // batch: previous send() still pending (single-in-flight)
  'NOT_CONNECTED', // beginSign*() called before connect() / restoreSession()
  'TIMEOUT', // dual-channel sign: no signer responded within the deadline
  'SIGN_FAILED', // the signer (popup or app) failed after the request reached it
  'BAD_REQUEST', // the wallet rejected the request as malformed or out of order
  'IN_APP_BROWSER', // known-broken in-app browser (WeChat, Facebook, …)
  'NO_BROWSER', // no window — SSR or non-browser runtime
  'PROTOCOL_ERROR', // the wallet popup answered with a malformed payload
  'UNKNOWN', // wallet-side catch-all
] as const

export type SoulPassErrorCode = (typeof SOULPASS_ERROR_CODE_LIST)[number]

const PAYMENT_ERROR_CODE_LIST = [
  'INVALID_CLIENT_SECRET', // the client secret is unknown, expired or revoked
  'PAYMENT_INTENT_INVALID', // the intent failed client-side shape validation
  'PAYMENT_INTENT_NOT_PAYABLE', // already settled, cancelled or in flight
  'PAYMENT_INTENT_EXPIRED', // the merchant's quote window has passed
  'PAYMENT_INSUFFICIENT_FUNDS', // no offered route the payer can cover
  'PAYMENT_API_ERROR', // payment backend unreachable or misbehaving
  'PAYMENT_PREPARATION_FAILED', // the server could not lock an attempt
  'PAYMENT_AUTHORIZATION_FAILED', // the payer leg failed inside the wallet
  'PAYMENT_STATUS_UNKNOWN', // submitted, but confirmation was never observed
  'PAYMENT_FAILED', // the intent reached a terminal non-success state
  'PAYMENT_IN_PROGRESS', // a second pay()/beginPayment() while one is in flight
] as const

export type PaymentErrorCode = (typeof PAYMENT_ERROR_CODE_LIST)[number]

const SOULPASS_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ...SOULPASS_ERROR_CODE_LIST,
  ...PAYMENT_ERROR_CODE_LIST,
])

const PAYMENT_ERROR_CODES: ReadonlySet<string> = new Set<string>(PAYMENT_ERROR_CODE_LIST)

export function isSoulPassErrorCode(code: unknown): code is SoulPassErrorCode | PaymentErrorCode {
  return typeof code === 'string' && SOULPASS_ERROR_CODES.has(code)
}

export function isPaymentErrorCode(code: string): code is PaymentErrorCode {
  return PAYMENT_ERROR_CODES.has(code)
}

export interface SoulPassErrorContext {
  /** Safe to retry the same call. Never set once value may have moved. */
  retryable?: boolean
  /** Set when the operation may already have taken effect on chain: retrieve, do not retry. */
  transactionId?: string
  paymentIntentId?: string
  cause?: unknown
}

export class SoulPassError extends Error {
  readonly code: SoulPassErrorCode | PaymentErrorCode
  readonly retryable: boolean
  readonly transactionId?: string
  readonly paymentIntentId?: string
  override readonly cause?: unknown

  constructor(
    code: SoulPassErrorCode | PaymentErrorCode,
    message?: string,
    context: SoulPassErrorContext = {},
  ) {
    super(message ?? code)
    this.name = 'SoulPassError'
    this.code = code
    this.retryable = context.retryable ?? false
    this.transactionId = context.transactionId
    this.paymentIntentId = context.paymentIntentId
    this.cause = context.cause
  }
}

/** Prefer to `instanceof`, which breaks when a bundler duplicates the SDK. Payment codes are included. */
export function isSoulPassError(err: unknown): err is SoulPassError {
  if (err instanceof SoulPassError) return true
  return err instanceof Error && isSoulPassErrorCode((err as { code?: unknown }).code)
}

const USER_DECLINED_CODES: ReadonlySet<string> = new Set<string>([
  'USER_REJECTED',
  'POPUP_CLOSED',
  'CANCELLED',
] satisfies SoulPassErrorCode[])

/** True when the payer declined, as opposed to a failure. */
export function isUserDeclined(err: unknown): boolean {
  return isSoulPassError(err) && USER_DECLINED_CODES.has(err.code)
}
