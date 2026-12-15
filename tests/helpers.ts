import { vi } from 'vitest'
import { SoulPassWallet } from '../src/wallet'

/** Character class + length of a relay channel id — the cross-stack contract
 * (backend validation, iOS AASA match) every test asserts against. */
export const CHANNEL_ID_CHARS = '[A-Za-z0-9_-]{22,64}'
export const CHANNEL_ID_RE = new RegExp(`^${CHANNEL_ID_CHARS}$`)

/** A relay (matrix-market) success: the bare payload, no envelope. */
export function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** A relay refusal: an RFC 7807 problem document (its `status` is a number). */
export function problemResponse(status: number, code: string, ext: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: 'Error', status, detail: code, instance: '/', code, ...ext }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })
}

/** The payment API (Java matrix-system) wraps every response in `{ code, success, data }`. */
export function envelopeResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 200, success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** Mock the four PopupManager touchpoints (open/send/onMessage/close) so a
 * wallet flow runs without a real window. Pass `isOpen` to also drive the
 * close watchdog. */
export function setupPopupSpies(w: SoulPassWallet, isOpen?: () => boolean) {
  const openSpy = vi
    .spyOn(w['popup'], 'open')
    .mockImplementation(() => ({}) as Window)
  const sendSpy = vi.spyOn(w['popup'], 'send').mockImplementation(() => {})
  vi.spyOn(w['popup'], 'close').mockImplementation(() => {})
  if (isOpen) {
    vi.spyOn(w['popup'], 'isOpen', 'get').mockImplementation(isOpen)
  }
  let onMessage: ((msg: any) => void) | null = null
  vi.spyOn(w['popup'], 'onMessage').mockImplementation((h) => {
    onMessage = h as typeof onMessage
  })
  return { openSpy, sendSpy, getOnMessage: () => onMessage }
}

/** TEST_VAULT is TEST_STATE's main vault: restoreSession refuses any other pairing. */
export const TEST_VAULT = '6YTsb2qvAYNd41o5WiiVz9PAnymMUM4aHSRBGjjfaUcd'
export const TEST_STATE = 'Hsj6NHEKypj4ReQyAhkTFpJhJFcLNJwhqV3fpPg32e8f'

/** A wallet primed past connect() — beginSign* passes assertConnected. */
export function connectedWallet(): SoulPassWallet {
  const w = new SoulPassWallet({ network: 'devnet' })
  w['handleConnectSuccess']({
    publicKey: TEST_VAULT,
    walletAddress: TEST_VAULT,
    accountAddress: TEST_STATE,
  } as any)
  return w
}
