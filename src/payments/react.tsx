/** `pay()` opens the wallet popup, which the browser allows only in the synchronous part of a click handler. */
import { useCallback, useMemo, useRef, useState } from 'react'
import { isSoulPassError, isUserDeclined } from '../errors'
import { PaymentError } from './errors'
import { SoulPassPayments } from './client'
import { createSoulPassPayments, type CreateSoulPassPaymentsConfig } from './factory'
import type { DirectPaymentInput, PaymentIntent, PaymentResult } from './types'

export interface UseSoulPassPaymentsResult {
  /**
   * Call directly in a click handler. Resolves `null` when nothing was charged (see `error`); rejects only with
   * `PAYMENT_STATUS_UNKNOWN`, when funds may have moved: use `recover()`, never start a second payment.
   */
  pay: (input: DirectPaymentInput) => Promise<PaymentResult | null>
  paying: boolean
  result: PaymentResult | null
  error: Error | null
  /** Funds may have moved without confirmation. Do not charge again; call `recover()`. */
  statusUnknown: boolean
  /** Non-null exactly when `statusUnknown` is true. */
  unknownPaymentIntentId: string | null
  /** Re-reads a payment this tab started; defaults to the status-unknown one. */
  recover: (paymentIntentId?: string) => Promise<PaymentIntent>
  reset: () => void
  payments: SoulPassPayments
}

/** `config` is read once per distinct set of field values, so a fresh object literal each render is fine. */
export function useSoulPassPayments(
  config: CreateSoulPassPaymentsConfig = {},
): UseSoulPassPaymentsResult {
  const payments = useMemo(
    () => createSoulPassPayments(config),
    [
      config.walletUrl,
      config.network,
      config.apiUrl,
      config.paymentApiUrl,
      config.confirmationTimeoutMs,
      config.confirmationPollIntervalMs,
      config.preferredNetworks?.join(','),
    ],
  )

  const [paying, setPaying] = useState(false)
  const [result, setResult] = useState<PaymentResult | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [statusUnknown, setStatusUnknown] = useState(false)
  const [unknownPaymentIntentId, setUnknownPaymentIntentId] = useState<string | null>(null)
  // A ref, so a `recover` created before the status-unknown render still sees the id.
  const unknownIntentRef = useRef<string | null>(null)
  // A second click can arrive before re-render, so state cannot guard against a double charge.
  const inFlight = useRef(false)

  const reset = useCallback(() => {
    setResult(null)
    setError(null)
    setStatusUnknown(false)
    setUnknownPaymentIntentId(null)
    unknownIntentRef.current = null
  }, [])

  const pay = useCallback(
    (input: DirectPaymentInput): Promise<PaymentResult | null> => {
      if (inFlight.current) return Promise.resolve(null)
      inFlight.current = true
      setPaying(true)
      setResult(null)
      setError(null)
      setStatusUnknown(false)
      setUnknownPaymentIntentId(null)
      unknownIntentRef.current = null
      return payments
        .pay(input)
        .then((settled) => {
          setResult(settled)
          return settled
        })
        .catch((cause: unknown) => {
          // A decline resolves to null and does not set `error`.
          if (isUserDeclined(cause)) return null
          setError(cause instanceof Error ? cause : new Error(String(cause)))
          if (isSoulPassError(cause) && cause.code === 'PAYMENT_STATUS_UNKNOWN') {
            setStatusUnknown(true)
            setUnknownPaymentIntentId(cause.paymentIntentId ?? null)
            unknownIntentRef.current = cause.paymentIntentId ?? null
            throw cause
          }
          return null
        })
        .finally(() => {
          inFlight.current = false
          setPaying(false)
        })
    },
    [payments],
  )

  const recover = useCallback(
    (paymentIntentId?: string) => {
      const target = paymentIntentId ?? unknownIntentRef.current
      if (!target) {
        return Promise.reject(new PaymentError(
          'PAYMENT_INTENT_INVALID',
          'No status-unknown payment to recover. Pass a paymentIntentId explicitly.',
        ))
      }
      return payments.retrieveDirectPayment(target)
    },
    [payments],
  )

  return {
    pay,
    paying,
    result,
    error,
    statusUnknown,
    unknownPaymentIntentId,
    recover,
    reset,
    payments,
  }
}
