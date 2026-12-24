/**
 * Server-side webhook verification. Call both {@link verifyPaymentWebhook} and {@link
 * assertPaymentWebhookMatchesOrder}: a valid signature only proves some payment settled, and anyone can create one
 * that carries your webhook URL and order id.
 */

import { concatBytes, hexToBytes as nobleHexToBytes } from '@noble/hashes/utils'
import { decimalToAtomic, sameAddress } from './amount'

export interface PaymentWebhookKey {
  keyId: string
  algorithm?: string
  /** Hex-encoded raw 32-byte Ed25519 public key. */
  publicKey: string
}

export interface PaymentWebhookEvent {
  id: string
  object: 'event'
  /** `payment_intent.<status>`, e.g. `payment_intent.succeeded`. */
  type: string
  created: number
  data: { object: PaymentWebhookPaymentIntent }
}

export interface PaymentWebhookPaymentIntent {
  id: string
  object: 'payment_intent'
  status: string
  /** The `reference` passed to `pay()`; without one the server stores its idempotency key, which you cannot match. */
  merchant_order_id: string | null
  /** `value` is an integer string in smallest units, scaled by `decimals`. */
  amount: { value: string; decimals: number; currency: string }
  metadata: Record<string, unknown>
  transaction: {
    id: string | null
    rail: string
    network: string
    chain_type: string
    chain_id: string
    asset: string
    asset_address: string
    /** Gross debit from the payer, smallest units. */
    amount: string
    /** What the recipient receives after the protocol fee, smallest units. */
    merchant_amount: string
    recipient: string
    protocol_fee: { basis_points: number | null; amount: string | null; recipient: string | null }
  }
  failure?: { code: string | null; reason: string | null }
}

export type PaymentWebhookFailureReason =
  | 'missing_header'
  | 'malformed_signature'
  | 'timestamp_out_of_tolerance'
  | 'unknown_key'
  | 'bad_signature'
  | 'malformed_body'
  | 'crypto_unavailable'
  | 'not_succeeded'
  | 'reference_mismatch'
  | 'currency_mismatch'
  | 'amount_mismatch'
  | 'recipient_mismatch'
  | 'asset_mismatch'

/** Thrown by the verifiers. Respond non-2xx and do not fulfil. */
export class PaymentWebhookError extends Error {
  readonly reason: PaymentWebhookFailureReason

  constructor(reason: PaymentWebhookFailureReason, message: string) {
    super(message)
    this.name = 'PaymentWebhookError'
    this.reason = reason
  }
}

type HeaderSource =
  | { get(name: string): string | null }
  | Readonly<Record<string, string | readonly string[] | undefined>>

export interface VerifyPaymentWebhookInput {
  /** The request body exactly as received — never a re-serialized JSON object. */
  rawBody: string | Uint8Array
  headers: HeaderSource
  keys: readonly PaymentWebhookKey[]
  /** Accepted clock skew / replay window. Default 300 seconds. */
  toleranceSeconds?: number
  nowSeconds?: number
}

const SIGNATURE_HEADER = 'soulpass-signature'
const KEY_ID_HEADER = 'soulpass-key-id'

/**
 * Throws {@link PaymentWebhookError} on failure. Not by itself permission to fulfil: follow with {@link
 * assertPaymentWebhookMatchesOrder}.
 */
export async function verifyPaymentWebhook(
  input: VerifyPaymentWebhookInput,
): Promise<PaymentWebhookEvent> {
  const signatureHeader = readHeader(input.headers, SIGNATURE_HEADER)
  const keyId = readHeader(input.headers, KEY_ID_HEADER)
  if (!signatureHeader || !keyId) {
    throw new PaymentWebhookError('missing_header', 'SoulPass-Signature and SoulPass-Key-Id are required.')
  }
  const { timestamp, signature } = parseSignatureHeader(signatureHeader)

  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const tolerance = input.toleranceSeconds ?? 300
  if (Math.abs(now - Number(timestamp)) > tolerance) {
    throw new PaymentWebhookError('timestamp_out_of_tolerance', 'Webhook timestamp is outside the accepted window.')
  }

  const key = input.keys.find((candidate) => candidate.keyId === keyId)
  if (!key || (key.algorithm !== undefined && key.algorithm.toLowerCase() !== 'ed25519')) {
    throw new PaymentWebhookError('unknown_key', `No ed25519 key published for key id ${keyId}.`)
  }
  const publicKey = hexToBytes(key.publicKey, 32)
  if (!publicKey) {
    throw new PaymentWebhookError('unknown_key', `Published key ${keyId} is not 32 hex-encoded bytes.`)
  }

  const encoder = new TextEncoder()
  const body = typeof input.rawBody === 'string' ? encoder.encode(input.rawBody) : input.rawBody
  const message = concatBytes(encoder.encode(`${timestamp}.`), body)

  if (!(await ed25519Verify(publicKey, signature, message))) {
    throw new PaymentWebhookError('bad_signature', 'Webhook signature does not verify.')
  }

  let event: unknown
  try {
    event = JSON.parse(typeof input.rawBody === 'string' ? input.rawBody : new TextDecoder().decode(body))
  } catch {
    throw new PaymentWebhookError('malformed_body', 'Webhook body is not JSON.')
  }
  if (!isEventShape(event)) {
    throw new PaymentWebhookError('malformed_body', 'Webhook body is not a payment_intent event.')
  }
  return event
}

export interface ExpectedPaymentOrder {
  reference: string
  /** Human decimal price you charged, e.g. `"10.50"` — same string you passed to `pay()`. */
  amount: string
  /** Asset code you charged in. Default `USDC` (the `pay()` default). */
  currency?: string
  recipients: readonly string[]
  /**
   * Every `(chain, asset contract)` you accept, as the event's `transaction.chain_id` / `asset_address`. An empty
   * list accepts nothing.
   */
  assets: readonly { chainId: string; assetAddress: string }[]
}

/** Throws unless the event is a succeeded payment of exactly this order to one of your addresses. */
export function assertPaymentWebhookMatchesOrder(
  event: PaymentWebhookEvent,
  expected: ExpectedPaymentOrder,
): void {
  // Callers may pass an event they parsed themselves.
  if (!isEventShape(event)) {
    throw new PaymentWebhookError('malformed_body', 'Webhook body is not a payment_intent event.')
  }
  const intent = event.data.object
  if (event.type !== 'payment_intent.succeeded' || intent.status !== 'succeeded') {
    throw new PaymentWebhookError('not_succeeded', `Event ${event.type} is not a settled payment.`)
  }
  if (intent.merchant_order_id !== expected.reference) {
    throw new PaymentWebhookError('reference_mismatch', 'Event reference does not match this order.')
  }
  const currency = (expected.currency ?? 'USDC').trim().toUpperCase()
  if (String(intent.amount.currency ?? '').toUpperCase() !== currency) {
    throw new PaymentWebhookError('currency_mismatch', 'Event currency does not match this order.')
  }
  const expectedAtomic = decimalToAtomic(expected.amount, intent.amount.decimals)
  // pay() never creates a zero-amount order, so "0" is a misconfigured expectation.
  if (expectedAtomic === null || expectedAtomic === '0' || intent.amount.value !== expectedAtomic) {
    throw new PaymentWebhookError('amount_mismatch', 'Event amount does not match this order.')
  }
  const recipient = intent.transaction.recipient
  if (typeof recipient !== 'string' || !expected.recipients.some((own) => sameAddress(own, recipient))) {
    throw new PaymentWebhookError('recipient_mismatch', 'Funds did not go to an address you own.')
  }
  // Without this, a same-named token on any chain, test networks included, would pass.
  const { chain_id: chainId, asset_address: asset } = intent.transaction
  const accepted = Array.isArray(expected.assets) ? expected.assets : []
  const allowed =
    typeof chainId === 'string' &&
    typeof asset === 'string' &&
    accepted.some((candidate) => candidate.chainId === chainId && sameAddress(candidate.assetAddress, asset))
  if (!allowed) {
    throw new PaymentWebhookError(
      'asset_mismatch',
      accepted.length === 0
        ? 'No accepted chain/asset was given for this order (expected.assets), so no event can match it.'
        : 'Event settled on a chain/asset you do not accept.',
    )
  }
}

function readHeader(headers: HeaderSource, name: string): string | null {
  if ('get' in headers && typeof headers.get === 'function') return headers.get(name)
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value) && value.length === 1) return value[0]
    return null
  }
  return null
}

function parseSignatureHeader(header: string): { timestamp: string; signature: Uint8Array } {
  let timestamp: string | null = null
  let signatureHex: string | null = null
  for (const part of header.split(',')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (name === 't') timestamp = value
    else if (name === 'ed25519') signatureHex = value
  }
  const signature = signatureHex === null ? null : hexToBytes(signatureHex, 64)
  if (timestamp === null || !/^\d{1,12}$/.test(timestamp) || !signature) {
    throw new PaymentWebhookError('malformed_signature', 'SoulPass-Signature must be "t=<seconds>,ed25519=<hex>".')
  }
  return { timestamp, signature }
}

function hexToBytes(hex: string, length: number): Uint8Array | null {
  try {
    const bytes = nobleHexToBytes(hex)
    return bytes.length === length ? bytes : null
  } catch {
    return null
  }
}

async function ed25519Verify(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new PaymentWebhookError('crypto_unavailable', 'WebCrypto is not available in this runtime.')
  }
  let key: CryptoKey
  try {
    key = await subtle.importKey('raw', publicKey as BufferSource, { name: 'Ed25519' }, false, ['verify'])
  } catch {
    throw new PaymentWebhookError('crypto_unavailable', 'This runtime\'s WebCrypto does not support Ed25519 (Node ≥ 20 does).')
  }
  return subtle.verify({ name: 'Ed25519' }, key, signature as BufferSource, message as BufferSource)
}

function isEventShape(value: unknown): value is PaymentWebhookEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<PaymentWebhookEvent>
  const intent = event.data?.object as Partial<PaymentWebhookPaymentIntent> | undefined
  return (
    typeof event.type === 'string' &&
    !!intent &&
    typeof intent.id === 'string' &&
    typeof intent.status === 'string' &&
    !!intent.amount &&
    typeof intent.amount.value === 'string' &&
    Number.isInteger(intent.amount.decimals) &&
    !!intent.transaction &&
    typeof intent.transaction === 'object'
  )
}
