/**
 * Relay client for the second leg of a dual-channel sign. Calls are anonymous: the 128-bit random channelId is the
 * capability, and the Origin label the server stores proves nothing. Send no header but `content-type`: others fail
 * the anonymous CORS preflight.
 */
import { base64urlNoPad } from './encoding'
import { SoulPassError } from './errors'
import type { SDKSignTransactionMessage } from './types'

const CHANNEL_ID_BYTES = 16

const SIGN_CHANNEL_PATH = '/mailbox/sign-channels'

/** Cross-repo contract: the iOS AASA match (`?channel=?*`) and the wallet popup key on this exact name. */
export const SIGN_CHANNEL_PARAM = 'channel'

export function generateChannelId(): string {
  const bytes = new Uint8Array(CHANNEL_ID_BYTES)
  crypto.getRandomValues(bytes)
  return base64urlNoPad(bytes)
}

/** The popup's own payload type; the server rejects any key it does not declare. */
export type SignChannelPayloadInput = SDKSignTransactionMessage['payload']

export interface SignChannelResult {
  status: 'completed' | 'cancelled' | 'error'
  signature?: string
  message?: string
}

/** `committed` means the app already locked the request for broadcast. */
type SignChannelCancelAnswer = SignChannelResult | { status: 'committed' }

const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'error'])

const RATE_LIMITED_FALLBACK_MS = 10_000

const JSON_HEADERS = { 'content-type': 'application/json' } as const

function resultOf(data: SignChannelResult): SignChannelResult {
  const result: SignChannelResult = { status: data.status }
  if (data.signature) result.signature = data.signature
  if (data.message) result.message = data.message
  return result
}

export class SignChannelClient {
  constructor(private readonly apiUrl: string) {}

  /** Never rejects: a relay failure must not break the popup leg. Returns whether the mailbox was created. */
  async putPayload(channelId: string, payload: SignChannelPayloadInput): Promise<boolean> {
    try {
      const res = await fetch(`${this.apiUrl}${SIGN_CHANNEL_PATH}/request`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ channelId, ...payload }),
      })
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * `cancelled` and the app's `commit` race for one slot, so the answer says whether anything can still land. Never
   * rejects; `null` when the relay could not be asked.
   */
  async cancel(channelId: string): Promise<SignChannelCancelAnswer | null> {
    try {
      const res = await fetch(`${this.apiUrl}${SIGN_CHANNEL_PATH}/cancel`, {
        method: 'POST',
        keepalive: true,
        headers: JSON_HEADERS,
        body: JSON.stringify({ channelId }),
      })
      if (!res.ok) return null
      const data = (await res.json()) as SignChannelCancelAnswer | null
      if (data?.status === 'committed') return { status: 'committed' }
      return data && TERMINAL_STATUSES.has(data.status) ? resultOf(data) : null
    } catch {
      return null
    }
  }

  /**
   * Polls until a terminal status; only an abort stops it (rejects `CANCELLED`). The overall timeout is the caller's.
   */
  async pollResult(
    channelId: string,
    opts: { signal: AbortSignal; intervalMs?: number },
  ): Promise<SignChannelResult> {
    const intervalMs = opts.intervalMs ?? 2000
    const url =
      `${this.apiUrl}${SIGN_CHANNEL_PATH}/result?channelId=` +
      encodeURIComponent(channelId)
    for (;;) {
      if (opts.signal.aborted) {
        throw new SoulPassError('CANCELLED', 'sign-channel poll aborted')
      }
      let waitMs = intervalMs
      try {
        const res = await fetch(url, { signal: opts.signal })
        if (res.ok) {
          const data = (await res.json()) as SignChannelResult | null
          if (data && TERMINAL_STATUSES.has(data.status)) return resultOf(data)
        } else if (res.status === 429) {
          waitMs = Math.max(intervalMs, await retryAfterMs(res))
        }
        // Any other refusal is a problem document, never an answer: keep waiting.
      } catch {
      }
      // Resolve at once if already aborted: a listener on a settled signal never fires.
      await new Promise<void>((resolve) => {
        if (opts.signal.aborted) return resolve()
        const timer = setTimeout(() => {
          opts.signal.removeEventListener('abort', onAbort)
          resolve()
        }, waitMs)
        const onAbort = () => {
          clearTimeout(timer)
          resolve()
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}

/** Read from the body, not `Retry-After`: a cross-origin page cannot read that header unless it is exposed. */
async function retryAfterMs(res: Response): Promise<number> {
  const body = (await res.json().catch(() => null)) as { retryAfterSec?: unknown } | null
  const seconds = body?.retryAfterSec
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000
    : RATE_LIMITED_FALLBACK_MS
}
