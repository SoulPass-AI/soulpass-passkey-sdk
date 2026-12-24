import { PaymentError } from './errors'
import type {
  CompletePaymentInput,
  CreatedPaymentIntent,
  CreateDirectPaymentInput,
  HttpPaymentIntentProviderConfig,
  PaymentFetch,
  PaymentIntent,
  PaymentIntentProvider,
  PreparedPayment,
  PreparePaymentInput,
  RetrievedPaymentIntent,
} from './types'

/**
 * Opts into semantic HTTP statuses, which `retryable` relies on. Error bodies still carry the merchant-facing
 * message. The soulpass relay has no envelope and no such header.
 */
const RESPONSE_MODE_HEADER = 'X-Matrix-Response-Mode'
const RESPONSE_MODE_HTTP_STATUS_V1 = 'http-status-v1'

interface ResponseEnvelope<T> {
  code: number
  message?: string
  data?: T
  success: boolean
}

/** The gateway path must carry this service context, or it 404s. */
const PAYMENT_API_SERVICE_PATH = '/system/v1'

/** Payment API base for a platform API root (e.g. `https://api.soulpass.ai/api`). */
export function paymentApiBaseFromRoot(apiRoot: string): string {
  return `${apiRoot.replace(/\/$/, '')}${PAYMENT_API_SERVICE_PATH}`
}

interface ErrorEnvelope {
  message?: string
  error?: { message?: string }
}

export class HttpPaymentIntentProvider implements PaymentIntentProvider {
  private readonly baseUrl: string
  private readonly fetchImpl: PaymentFetch
  private readonly extraHeaders: Readonly<Record<string, string>>

  constructor(config: HttpPaymentIntentProviderConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl)
    const fetchImpl = config.fetch ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') {
      throw new PaymentError('PAYMENT_API_ERROR', 'No fetch implementation is available for the payment provider.')
    }
    this.fetchImpl = fetchImpl.bind(globalThis)
    this.extraHeaders = config.headers ?? {}
  }

  createDirect(input: CreateDirectPaymentInput): Promise<CreatedPaymentIntent> {
    return this.post<CreatedPaymentIntent>('/payment-intents/direct', {
      // The create endpoint sends no client secret, so its 401/403/404 must never be reported as
      // INVALID_CLIENT_SECRET.
      credentialed: false,
      headers: { 'Idempotency-Key': input.idempotencyKey },
      payload: {
        amount: input.amount,
        currency: input.currency,
        settlementOptions: input.settlementOptions,
        ...(input.reference ? { reference: input.reference } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.expiresInSeconds ? { expiresInSeconds: input.expiresInSeconds } : {}),
        ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
      },
      networkMessage: 'Could not create the payment session.',
    })
  }

  retrieve(clientSecret: string): Promise<RetrievedPaymentIntent> {
    return this.post<RetrievedPaymentIntent>('/payment-intents/retrieve', {
      headers: { 'X-SoulPass-Client-Secret': clientSecret },
    })
  }

  prepare(clientSecret: string, input: PreparePaymentInput): Promise<PreparedPayment> {
    return this.post<PreparedPayment>('/payment-intents/prepare', {
      headers: { 'X-SoulPass-Client-Secret': clientSecret },
      payload: {
        settlementOptionId: input.settlementOptionId,
        payerAddress: input.payerAddress,
      },
    })
  }

  complete(input: CompletePaymentInput): Promise<PaymentIntent> {
    return this.post<PaymentIntent>('/payment-intents/complete', {
      headers: { 'X-SoulPass-Client-Secret': input.clientSecret },
      payload: {
        paymentIntentId: input.paymentIntentId,
        attemptId: input.attemptId,
        transactionId: input.transactionId,
      },
    })
  }

  private async post<T>(
    path: string,
    options: {
      headers: Readonly<Record<string, string>>
      payload?: Readonly<Record<string, unknown>>
      networkMessage?: string
      /** False only for the public create endpoint. Default true. */
      credentialed?: boolean
    },
  ): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          ...this.extraHeaders,
          'Content-Type': 'application/json',
          [RESPONSE_MODE_HEADER]: RESPONSE_MODE_HTTP_STATUS_V1,
          ...options.headers,
        },
        body: options.payload ? JSON.stringify(options.payload) : undefined,
      })
    } catch (cause) {
      throw new PaymentError(
        'PAYMENT_API_ERROR',
        options.networkMessage ?? 'Could not reach the payment API.',
        { retryable: true, cause },
      )
    }

    const body = await parseJson(response)
    if (!response.ok) {
      throw classifyHttpError(response.status, readErrorMessage(body), options.credentialed ?? true)
    }
    if (!isResponseEnvelope<T>(body)) {
      throw new PaymentError('PAYMENT_API_ERROR', 'Payment API returned an invalid response envelope.')
    }
    if (!body.success) {
      throw new PaymentError(
        'PAYMENT_API_ERROR',
        readErrorMessage(body) ?? `Payment API request failed (${body.code}).`,
      )
    }
    if (body.data === undefined || body.data === null) {
      throw new PaymentError('PAYMENT_API_ERROR', 'Payment API response data is missing.')
    }
    return body.data
  }
}

function normalizeBaseUrl(value: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new PaymentError('PAYMENT_API_ERROR', 'Payment API baseUrl is invalid.')
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
    throw new PaymentError('PAYMENT_API_ERROR', 'Payment API baseUrl must use HTTPS (HTTP is allowed only on localhost).')
  }
  if (parsed.search || parsed.hash) {
    throw new PaymentError('PAYMENT_API_ERROR', 'Payment API baseUrl cannot contain a query string or fragment.')
  }
  return parsed.toString().replace(/\/$/, '')
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (cause) {
    if (response.ok) {
      throw new PaymentError('PAYMENT_API_ERROR', 'Payment API returned invalid JSON.', { cause })
    }
    return null
  }
}

function isResponseEnvelope<T>(body: unknown): body is ResponseEnvelope<T> {
  if (!body || typeof body !== 'object') return false
  const envelope = body as Partial<ResponseEnvelope<T>>
  return typeof envelope.code === 'number' && typeof envelope.success === 'boolean'
}

function readErrorMessage(body: unknown): string | null {
  const envelope = body as ErrorEnvelope | null
  const message = envelope?.message ?? envelope?.error?.message
  return typeof message === 'string' && message.length <= 500 ? message : null
}

/**
 * An expired intent arrives as `PAYMENT_INTENT_NOT_PAYABLE` (business code 12003, 409); 410 is for deployments that
 * distinguish them.
 */
function classifyHttpError(
  status: number,
  message: string | null,
  credentialed: boolean,
): PaymentError {
  const safeMessage = message ?? `Payment API request failed (${status}).`
  if (status === 401 || status === 403 || status === 404) {
    // A secret never sent cannot be wrong; this usually means a wrong paymentApiUrl or a proxy.
    if (!credentialed) {
      return new PaymentError(
        'PAYMENT_API_ERROR',
        message
          ?? `Payment API rejected the create request (${status}). `
            + 'Check that paymentApiUrl points at the payment API version root '
            + `(for example https://api.soulpass.ai/api${PAYMENT_API_SERVICE_PATH}).`,
      )
    }
    return new PaymentError('INVALID_CLIENT_SECRET', safeMessage)
  }
  if (status === 409) return new PaymentError('PAYMENT_INTENT_NOT_PAYABLE', safeMessage)
  if (status === 410) return new PaymentError('PAYMENT_INTENT_EXPIRED', safeMessage)
  return new PaymentError('PAYMENT_API_ERROR', safeMessage, {
    retryable: isRetryableStatus(status),
  })
}

/** Not `status >= 500`: 501 is business code 700 (feature under development), which is permanent. */
function isRetryableStatus(status: number): boolean {
  if (status === 408 || status === 429) return true
  return status === 500 || status === 502 || status === 503 || status === 504
}
