import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SoulPassWallet } from '../src/wallet'
import { SoulPassError } from '../src/errors'
import { CHANNEL_ID_CHARS, jsonResponse } from './helpers'

const CHANNEL_RE = new RegExp(`[?&]channel=(${CHANNEL_ID_CHARS})(&|$)`)
/** A well-formed base58 transaction signature (64 bytes). */
const APP_SIG = '4wC9xkS7gqVzHZmrMiTbPS1CZV1XFJsTH9r2ofuKaGnGZGU44WR16wEoCAWwmzWb6nV9LMeFizT2ZgnhLYjzCdEz'

type PopupHarness = {
  wallet: SoulPassWallet
  openedPaths: string[]
  emit: (msg: unknown) => void
  sendSpy: ReturnType<typeof vi.fn>
  setPopupOpen: (open: boolean) => void
}

function harness(config: ConstructorParameters<typeof SoulPassWallet>[0] = {}): PopupHarness {
  const wallet = new SoulPassWallet({ network: 'devnet', ...config })
  wallet['handleConnectSuccess']({
    publicKey: 'VauLtPda11111111111111111111111111111111111',
    walletAddress: 'VauLtPda11111111111111111111111111111111111',
    accountAddress: 'StatePda1111111111111111111111111111111111',
  } as any)

  const openedPaths: string[] = []
  let handler: ((msg: unknown) => void) | null = null
  let popupOpen = true
  const popup = wallet['popup']
  vi.spyOn(popup, 'open').mockImplementation((path: string) => {
    openedPaths.push(path)
    return {} as Window
  })
  const sendSpy = vi.fn()
  // Mirror the real PopupManager.send throw shape so the mock can't drift
  // from the behavior under test.
  vi.spyOn(popup, 'send').mockImplementation((msg: unknown) => {
    if (!popupOpen) throw new SoulPassError('POPUP_CLOSED', 'Popup is not open')
    sendSpy(msg)
  })
  vi.spyOn(popup, 'onMessage').mockImplementation((h) => {
    handler = h as typeof handler
  })
  vi.spyOn(popup, 'close').mockImplementation(() => {
    popupOpen = false
  })
  Object.defineProperty(popup, 'isOpen', { get: () => popupOpen, configurable: true })

  return {
    wallet,
    openedPaths,
    emit: (msg) => handler?.(msg),
    sendSpy,
    setPopupOpen: (open) => {
      popupOpen = open
    },
  }
}

type FetchCall = { url: string; init?: RequestInit }

function stubRelay(
  pollStatus: () => Record<string, unknown>,
  cancelAnswer: () => Record<string, unknown> = () => ({ status: 'cancelled' }),
) {
  const calls: FetchCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url.includes('/sign-channels/result')) return jsonResponse(pollStatus())
      return jsonResponse(url.endsWith('/cancel') ? cancelAnswer() : {})
    }),
  )
  return calls
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('dual-channel beginSignTransaction', () => {
  it('opens /wallet/sign with a channel param; message/batch paths carry none', () => {
    const h = harness()
    stubRelay(() => ({ status: 'pending' }))
    h.wallet.beginSignTransaction()
    expect(h.openedPaths[0]).toMatch(/^\/wallet\/sign\?channel=/)
    expect(h.openedPaths[0]).toMatch(CHANNEL_RE)

    h.wallet.beginSignMessage()
    expect(h.openedPaths[1]).toBe('/wallet/message')

    h.wallet.beginBatchSignTransaction()
    expect(h.openedPaths[2]).toBe('/wallet/sign')
  })

  it('send() mirrors the payload to the relay under the same channelId', async () => {
    const h = harness()
    const calls = stubRelay(() => ({ status: 'pending' }))
    const session = h.wallet.beginSignTransaction()
    const channelId = h.openedPaths[0].match(CHANNEL_RE)![1]

    const p = session.send(new Uint8Array([1, 2, 3]))
    p.catch(() => {}) // cancelled at the end of the test — rejection expected
    await vi.advanceTimersByTimeAsync(10)

    const put = calls.find((c) => c.url.endsWith('/mailbox/sign-channels/request'))
    expect(put).toBeDefined()
    const body = JSON.parse(put!.init!.body as string)
    expect(body.channelId).toBe(channelId)
    expect(body.transaction).toBe('AQID')
    expect(body.walletAddress).toBe('StatePda1111111111111111111111111111111111')
    expect(body.vaultIndex).toBe(0)
    expect(Object.keys(body).sort()).toEqual(['channelId', 'network', 'transaction', 'vaultIndex', 'walletAddress'])
    session.cancel()
  })

  it('popup wins: SIGN_SUCCESS resolves and the relay poll stops', async () => {
    const h = harness()
    const calls = stubRelay(() => ({ status: 'pending' }))
    const session = h.wallet.beginSignTransaction()
    h.emit({ type: 'READY' })
    const p = session.send(new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(10)
    const sentId = (h.sendSpy.mock.calls[0][0] as { id: string }).id
    h.emit({ type: 'SIGN_SUCCESS', id: sentId, payload: { signature: 'popup-sig' } })
    await expect(p).resolves.toEqual({ signature: 'popup-sig' })
    const pollsAtResolve = calls.filter((c) => c.url.includes('/sign-channels/result')).length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.filter((c) => c.url.includes('/sign-channels/result')).length).toBe(pollsAtResolve)
  })

  it('relay wins: app-completed status resolves with the signature', async () => {
    const h = harness()
    let status: Record<string, unknown> = { status: 'claimed' }
    stubRelay(() => status)
    const session = h.wallet.beginSignTransaction()
    const p = session.send(new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(10)
    status = { status: 'completed', signature: APP_SIG }
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).resolves.toEqual({ signature: APP_SIG })
  })

  it('relay cancelled rejects as USER_REJECTED', async () => {
    const h = harness()
    stubRelay(() => ({ status: 'cancelled' }))
    const session = h.wallet.beginSignTransaction()
    const p = session.send(new Uint8Array([1]))
    p.catch(() => {})
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).rejects.toMatchObject({ code: 'USER_REJECTED' })
  })

  it('popup closing does NOT kill a channel flow — relay leg finishes it', async () => {
    const h = harness()
    let status: Record<string, unknown> = { status: 'claimed' }
    stubRelay(() => status)
    const session = h.wallet.beginSignTransaction()
    const p = session.send(new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(10)
    // Universal-link takeover: the popup window dies without any postMessage.
    h.setPopupOpen(false)
    await vi.advanceTimersByTimeAsync(2000) // watchdog ticks past 500ms — must not reject
    status = { status: 'completed', signature: APP_SIG }
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).resolves.toEqual({ signature: APP_SIG })
  })

  it('non-channel flows keep the POPUP_CLOSED watchdog behavior', async () => {
    const h = harness()
    stubRelay(() => ({ status: 'pending' }))
    const session = h.wallet.beginSignMessage()
    const p = session.send(new Uint8Array([1]))
    p.catch(() => {})
    h.setPopupOpen(false)
    await vi.advanceTimersByTimeAsync(600)
    await expect(p).rejects.toMatchObject({ code: 'POPUP_CLOSED' })
  })

  it('rejects with TIMEOUT when no signer ever responds', async () => {
    const h = harness()
    stubRelay(() => ({ status: 'pending' }))
    const session = h.wallet.beginSignTransaction()
    const p = session.send(new Uint8Array([1]))
    p.catch(() => {})
    await vi.advanceTimersByTimeAsync(301_000)
    await expect(p).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('send() survives a popup that already died when the channel leg exists', async () => {
    const h = harness()
    let status: Record<string, unknown> = { status: 'pending' }
    stubRelay(() => status)
    const session = h.wallet.beginSignTransaction()
    h.emit({ type: 'READY' })
    h.setPopupOpen(false) // takeover happened before the dApp finished building the tx
    const p = session.send(new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(10)
    status = { status: 'completed', signature: APP_SIG }
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).resolves.toEqual({ signature: APP_SIG })
  })

  describe('the relay mailbox is cancelled unless the relay itself answered', () => {
    const cancels = (calls: FetchCall[]) => calls.filter((c) => c.url.endsWith('/mailbox/sign-channels/cancel'))

    async function started(pollStatus: () => Record<string, unknown> = () => ({ status: 'pending' })) {
      const h = harness()
      const calls = stubRelay(pollStatus)
      const session = h.wallet.beginSignTransaction()
      const channelId = h.openedPaths[0].match(CHANNEL_RE)![1]
      h.emit({ type: 'READY' })
      const p = session.send(new Uint8Array([1]))
      p.catch(() => {})
      await vi.advanceTimersByTimeAsync(10)
      const sentId = (h.sendSpy.mock.calls[0][0] as { id: string }).id
      return { h, calls, session, channelId, p, sentId }
    }

    it.each([
      ['the popup signed', (t: Awaited<ReturnType<typeof started>>) =>
        t.h.emit({ type: 'SIGN_SUCCESS', id: t.sentId, payload: { signature: 'popup-sig' } })],
      ['the popup refused', (t: Awaited<ReturnType<typeof started>>) =>
        t.h.emit({ type: 'ERROR', id: t.sentId, payload: { code: 'USER_REJECTED', message: 'no' } })],
      ['the dApp called cancel()', (t: Awaited<ReturnType<typeof started>>) => t.session.cancel()],
    ])('when %s', async (_name, end) => {
      const t = await started()
      end(t)
      await vi.advanceTimersByTimeAsync(10)
      const sent = cancels(t.calls)
      expect(sent).toHaveLength(1)
      expect(JSON.parse(sent[0].init!.body as string)).toEqual({ channelId: t.channelId })
      expect(sent[0].init!.keepalive).toBe(true)
    })

    it('when the deadline passes', async () => {
      const t = await started()
      await vi.advanceTimersByTimeAsync(301_000)
      await expect(t.p).rejects.toMatchObject({ code: 'TIMEOUT' })
      expect(cancels(t.calls)).toHaveLength(1)
    })

    it('at the deadline, an app that already committed is waited for, not reported as a timeout', async () => {
      const h = harness()
      let poll: Record<string, unknown> = { status: 'committed' }
      const calls = stubRelay(() => poll, () => ({ status: 'committed' }))
      const session = h.wallet.beginSignTransaction()
      h.emit({ type: 'READY' })
      const p = session.send(new Uint8Array([1]))
      p.catch(() => {})
      await vi.advanceTimersByTimeAsync(301_000)
      expect(cancels(calls)).toHaveLength(1)
      poll = { status: 'completed', signature: APP_SIG }
      await vi.advanceTimersByTimeAsync(2500)
      await expect(p).resolves.toEqual({ signature: APP_SIG })
    })

    it('a committed app whose result never arrives ends as SIGN_FAILED, never TIMEOUT', async () => {
      const h = harness()
      stubRelay(() => ({ status: 'pending' }), () => ({ status: 'committed' }))
      const session = h.wallet.beginSignTransaction()
      h.emit({ type: 'READY' })
      const p = session.send(new Uint8Array([1]))
      p.catch(() => {})
      await vi.advanceTimersByTimeAsync(301_000 + 300_000)
      await expect(p).rejects.toMatchObject({ code: 'SIGN_FAILED' })
    })

    it('at the deadline, a result the cancel reveals is the outcome', async () => {
      const h = harness()
      stubRelay(() => ({ status: 'pending' }), () => ({ status: 'completed', signature: APP_SIG }))
      const session = h.wallet.beginSignTransaction()
      h.emit({ type: 'READY' })
      const p = session.send(new Uint8Array([1]))
      p.catch(() => {})
      await vi.advanceTimersByTimeAsync(301_000)
      await expect(p).resolves.toEqual({ signature: APP_SIG })
    })

    it('after the payload lands, when the flow ended while it was in flight', async () => {
      const h = harness()
      let landPut: (() => void) | undefined
      const calls: FetchCall[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        if (url.endsWith('/sign-channels/request')) await new Promise<void>((r) => { landPut = r })
        return jsonResponse({ status: 'pending' })
      }))
      const session = h.wallet.beginSignTransaction()
      session.send(new Uint8Array([1])).catch(() => {})
      await vi.advanceTimersByTimeAsync(10)
      session.cancel()
      expect(cancels(calls)).toHaveLength(0)
      landPut!()
      await vi.advanceTimersByTimeAsync(10)
      expect(cancels(calls)).toHaveLength(1)
      expect(calls.some((c) => c.url.includes('/sign-channels/result'))).toBe(false)
    })

    it.each([
      ['completed', { status: 'completed', signature: APP_SIG }],
      ['cancelled', { status: 'cancelled' }],
      ['error', { status: 'error', message: 'boom' }],
    ])('not when the relay answered %s', async (_name, status) => {
      const t = await started(() => status)
      await vi.advanceTimersByTimeAsync(2500)
      await t.p.catch(() => {})
      expect(cancels(t.calls)).toHaveLength(0)
    })

    it('not when the payload never landed', async () => {
      const h = harness()
      const calls: FetchCall[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        return url.endsWith('/sign-channels/request') ? new Response('{}', { status: 500 }) : jsonResponse({})
      }))
      const session = h.wallet.beginSignTransaction()
      session.send(new Uint8Array([1])).catch(() => {})
      await vi.advanceTimersByTimeAsync(10)
      session.cancel()
      await vi.advanceTimersByTimeAsync(10)
      expect(cancels(calls)).toHaveLength(0)
    })
  })

  it("a relay \"completed\" with a v2 transaction's hex ID resolves with it", async () => {
    const h = harness()
    const id = 'f6d9b552a6c6330a1f5587cd319fa2290028a98b4c0fef9c22f363436983a863'
    stubRelay(() => ({ status: 'completed', signature: id }))
    const p = h.wallet.beginSignTransaction().send(new Uint8Array([1]))
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).resolves.toMatchObject({ signature: id })
  })

  it.each([
    ['no signature', { status: 'completed' }],
    ['a non-string signature', { status: 'completed', signature: 42 }],
    ['a signature that is not 64 base58 bytes', { status: 'completed', signature: 'app-sig' }],
  ])('a relay "completed" with %s rejects as PROTOCOL_ERROR', async (_name, status) => {
    const h = harness()
    stubRelay(() => status)
    const p = h.wallet.beginSignTransaction().send(new Uint8Array([1]))
    p.catch(() => {})
    await vi.advanceTimersByTimeAsync(2500)
    await expect(p).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
  })

  it('cancel() aborts the relay poll', async () => {
    const h = harness()
    const calls = stubRelay(() => ({ status: 'pending' }))
    const session = h.wallet.beginSignTransaction()
    const p = session.send(new Uint8Array([1]))
    p.catch(() => {})
    await vi.advanceTimersByTimeAsync(4500)
    session.cancel('done testing')
    const pollsAtCancel = calls.filter((c) => c.url.includes('/sign-channels/result')).length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.filter((c) => c.url.includes('/sign-channels/result')).length).toBe(pollsAtCancel)
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})
