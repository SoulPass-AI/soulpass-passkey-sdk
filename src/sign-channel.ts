/**
 * Sign-channel relay client — the second leg of the dual-channel sign flow.
 *
 * The popup postMessage protocol stays the primary leg; this client mirrors
 * every SIGN_TRANSACTION payload to the backend relay so that when iOS takes
 * over the sign URL via universal link (the popup window never comes up),
 * the app can fetch the payload and the SDK can learn the outcome by
 * polling. Whoever answers first wins — see `wallet.ts`.
 *
 * The three dApp-side calls are anonymous by design: the channelId itself is
 * the capability (128-bit CSPRNG). The payload carries no secrets — a compiled transaction,
 * the wallet's identity (state PDA) and the index of the vault it moves; the
 * app derives that vault itself rather than trusting one from the dApp. The
 * server copies the HTTP Origin header into the mailbox as an unverified label
 * (any non-browser client forges it); it never proves which site asked.
 *
 * A flow that ends any other way than by the relay's own terminal answer
 * (popup reply, `cancel()`, deadline) cancels the mailbox, so the app can no
 * longer claim a request the dApp has already given up on.
 *
 * Wire (matrix-market `edge/mailbox`): success bodies are the bare payload,
 * failures are RFC 7807 problem documents. The request sends only
 * `content-type` — every other header would have to pass the anonymous CORS
 * preflight.
 */
import { base64urlNoPad } from './encoding'
import { SoulPassError } from './errors'
import type { SDKSignTransactionMessage } from './types'

const CHANNEL_ID_BYTES = 16

/** Relay route base — every endpoint below lives under it. */
const SIGN_CHANNEL_PATH = '/user/v1/sign-channels'

/**
 * Query-param name the sign URL carries the channel id under. Cross-repo
 * contract: the iOS AASA component match (`?channel=?*`) and the wallet popup
 * both key on this exact string — rename here and both must follow.
 */
export const SIGN_CHANNEL_PARAM = 'channel'

export function generateChannelId(): string {
  const bytes = new Uint8Array(CHANNEL_ID_BYTES)
  crypto.getRandomValues(bytes)
  return base64urlNoPad(bytes)
}

/**
 * The relay mirrors the popup payload verbatim, so it reuses the popup's own
 * payload type — one definition means a new SIGN_TRANSACTION field can't
 * reach the popup leg while silently missing the relay leg, and the relay
 * can't accept branded values (StatePda, SoulPassNetwork) the popup rejects —
 * in particular a vault cannot stand in for the wallet identity. The server
 * rejects any key it does not declare, so nothing may be added here.
 */
export type SignChannelPayloadInput = SDKSignTransactionMessage['payload']

export interface SignChannelResult {
  status: 'completed' | 'cancelled' | 'error'
  signature?: string
  message?: string
}

/**
 * What `cancel` learns: `cancelled` (the mailbox is closed, nothing will land),
 * `committed` (the app already locked it for broadcast — the transaction is on
 * its way and only its result is still to come), or the result itself.
 */
type SignChannelCancelAnswer = SignChannelResult | { status: 'committed' }

const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'error'])

/** Fallback wait when a 429 carries no usable `retryAfterSec`. */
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

  /**
   * Mirror the sign payload to the relay. Never rejects — the popup leg is
   * still alive, and a relay hiccup must not break the flow that worked
   * before the relay existed. Returns whether the mailbox was created: a
   * failed mirror means no app can ever fetch the payload, so the caller can
   * skip polling a channel that is guaranteed to stay empty.
   */
  async putPayload(channelId: string, payload: SignChannelPayloadInput): Promise<boolean> {
    try {
      const res = await fetch(`${this.apiUrl}${SIGN_CHANNEL_PATH}/payload`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ channelId, ...payload }),
      })
      return res.ok
    } catch {
      // Relay unreachable — popup leg carries the flow.
      return false
    }
  }

  /**
   * Close the mailbox. The relay settles each mailbox once: `cancelled` and the
   * app's `commit` (taken right before it broadcasts) race for the same slot,
   * first writer wins. So the answer says which side won — `cancelled` means
   * nothing will land; `committed` or a result means the app got there first
   * and the transaction will (or did) land. Anonymous like `putPayload` (the
   * channelId is the capability). Never rejects; `null` when the relay could
   * not be asked. `keepalive` lets it outlive a page that is navigating away.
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
   * Poll until a terminal status. Transient network errors and refusals keep
   * polling — a 429 waits out its `retryAfterSec` first; only an abort stops
   * the loop (rejects with a `CANCELLED` SoulPassError). Overall timeout is
   * the caller's responsibility — it owns the popup leg and the deadline.
   */
  async pollResult(
    channelId: string,
    opts: { signal: AbortSignal; intervalMs?: number },
  ): Promise<SignChannelResult> {
    const intervalMs = opts.intervalMs ?? 2000
    const url =
      `${this.apiUrl}${SIGN_CHANNEL_PATH}/result-poll?channelId=` +
      encodeURIComponent(channelId)
    for (;;) {
      if (opts.signal.aborted) {
        throw new SoulPassError('CANCELLED', 'sign-channel poll aborted')
      }
      let waitMs = intervalMs
      try {
        // Signal-aware so an abort mid-flight drops the request instead of
        // paying for a round-trip whose answer nobody reads.
        const res = await fetch(url, { signal: opts.signal })
        if (res.ok) {
          const data = (await res.json()) as SignChannelResult | null
          if (data && TERMINAL_STATUSES.has(data.status)) return resultOf(data)
        } else if (res.status === 429) {
          waitMs = Math.max(intervalMs, await retryAfterMs(res))
        }
        // Any other refusal is a problem document, never an answer: keep waiting.
      } catch {
        // Transient relay/network error — keep polling until abort.
      }
      // Sleep, waking early on abort. Resolve-only: the loop head above owns
      // the single abort throw. Resolving immediately when already aborted
      // matters — a listener attached to a settled signal never fires, and
      // the pending timer would pin this closure for a full interval.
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

/**
 * How long a 429 asks us to wait. Read from the problem document's
 * `retryAfterSec`, not the `Retry-After` header: a cross-origin page cannot
 * read a non-safelisted response header unless the server exposes it.
 */
async function retryAfterMs(res: Response): Promise<number> {
  const body = (await res.json().catch(() => null)) as { retryAfterSec?: unknown } | null
  const seconds = body?.retryAfterSec
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000
    : RATE_LIMITED_FALLBACK_MS
}
