import { SoulPassError, isPaymentErrorCode } from '../errors'
import type { PaymentErrorCode, SoulPassErrorContext } from '../errors'

export type { PaymentErrorCode }

/**
 * A transaction id on `PAYMENT_STATUS_UNKNOWN` means value may have moved: retrieve the PaymentIntent, never start a
 * new payment.
 */
export class PaymentError extends SoulPassError {
  override readonly code: PaymentErrorCode

  constructor(
    code: PaymentErrorCode,
    message: string,
    context: SoulPassErrorContext = {},
  ) {
    super(code, message, context)
    this.name = 'PaymentError'
    this.code = code
  }
}

/** `isSoulPassError` also covers wallet-side rejections; use this to read payment fields. */
export function isPaymentError(err: unknown): err is PaymentError {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' && isPaymentErrorCode(code)
}
