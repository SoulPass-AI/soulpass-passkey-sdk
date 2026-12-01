import { describe, it, expect, vi, afterEach } from 'vitest'
import { PopupSession } from '../src/popup-session'
import { PopupManager } from '../src/popup-manager'
import type { PopupMessage, SDKMessage } from '../src/types'

/** Minimal PopupManager stand-in — PopupSession only touches these six. */
function fakePopup() {
  let handler: ((msg: PopupMessage) => void) | null = null
  const api = {
    send: vi.fn(),
    close: vi.fn(),
    onMessage: vi.fn((h: (msg: PopupMessage) => void) => {
      handler = h
    }),
    open: vi.fn(),
    removeMessageHandler: vi.fn(),
    watchClosed: vi.fn(() => vi.fn()),
  }
  return {
    manager: api as unknown as PopupManager,
    api,
    emit: (msg: PopupMessage) => handler?.(msg),
  }
}

const MSG = { type: 'SIGN_TRANSACTION', id: 'a', payload: {} } as unknown as SDKMessage

describe('PopupSession', () => {
  it('holds the payload until READY, then flushes it exactly once', () => {
    const p = fakePopup()
    const session = new PopupSession(p.manager)
    session.listen(() => 'a', vi.fn())
    session.open('/wallet/sign')

    session.send(MSG)
    expect(p.api.send).not.toHaveBeenCalled()

    p.emit({ type: 'READY' } as PopupMessage)
    expect(p.api.send).toHaveBeenCalledTimes(1)

    p.emit({ type: 'READY' } as PopupMessage)
    expect(p.api.send).toHaveBeenCalledTimes(1)
  })

  it('sends straight through once READY has arrived', () => {
    const p = fakePopup()
    const session = new PopupSession(p.manager)
    session.listen(() => 'a', vi.fn())
    session.open('/wallet/sign')
    p.emit({ type: 'READY' } as PopupMessage)

    session.send(MSG)
    expect(p.api.send).toHaveBeenCalledTimes(1)
  })

  it('drops replies whose id does not match the current leg', () => {
    const p = fakePopup()
    const session = new PopupSession(p.manager)
    const handler = vi.fn()
    session.listen(() => 'a', handler)
    session.open('/wallet/sign')

    p.emit({ type: 'SIGN_SUCCESS', id: 'other', payload: { signature: 'x' } } as PopupMessage)
    expect(handler).not.toHaveBeenCalled()

    p.emit({ type: 'SIGN_SUCCESS', id: 'a', payload: { signature: 'x' } } as PopupMessage)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('follows a correlation id that changes between legs', () => {
    const p = fakePopup()
    const session = new PopupSession(p.manager)
    const handler = vi.fn()
    let current = 'first'
    session.listen(() => current, handler)
    session.open('/wallet/sign')

    p.emit({ type: 'SIGN_SUCCESS', id: 'second', payload: { signature: 'x' } } as PopupMessage)
    expect(handler).not.toHaveBeenCalled()

    current = 'second'
    p.emit({ type: 'SIGN_SUCCESS', id: 'second', payload: { signature: 'x' } } as PopupMessage)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('disposes once and stops delivering afterwards', () => {
    const p = fakePopup()
    const stop = vi.fn()
    p.api.watchClosed.mockReturnValue(stop)
    const session = new PopupSession(p.manager)
    const handler = vi.fn()
    session.listen(() => 'a', handler)
    session.open('/wallet/sign')
    session.watchClose(vi.fn())

    session.dispose()
    session.dispose()

    expect(session.closed).toBe(true)
    expect(p.api.close).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)

    p.emit({ type: 'SIGN_SUCCESS', id: 'a', payload: { signature: 'x' } } as PopupMessage)
    expect(handler).not.toHaveBeenCalled()
  })

  it('releases a payload queued before READY when disposed', () => {
    const p = fakePopup()
    const session = new PopupSession(p.manager)
    session.listen(() => 'a', vi.fn())
    session.open('/wallet/sign')

    session.send(MSG)
    session.dispose()

    // The user closed the window before the popup ever handshook; the held
    // payload must not reach a reopened window, nor stay referenced.
    p.emit({ type: 'READY' } as PopupMessage)
    expect(p.api.send).not.toHaveBeenCalled()
  })
})

/**
 * Every flow shares one named wallet window, so a second flow's open()
 * navigates the first flow's window away. These run against the real
 * PopupManager: the bug lived in what two sessions did to one manager.
 */
describe('PopupSession — one window, one holder', () => {
  const ORIGIN = 'https://soulpass.ai'

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** window.open that hands back the same named window, like a browser does. */
  function stubWindow() {
    const win = { closed: false, close: vi.fn(), postMessage: vi.fn() }
    win.close.mockImplementation(() => {
      win.closed = true
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => win as unknown as Window)
    const deliver = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent('message', { data, origin: ORIGIN, source: win as unknown as Window }),
      )
    return { win, open, deliver }
  }

  function start(manager: PopupManager, id: string) {
    const session = new PopupSession(manager)
    const handler = vi.fn()
    session.listen(() => id, handler)
    session.open('/wallet/sign')
    return { session, handler }
  }

  it('a flow that lost the window to a later one cannot close it or cut its listener', () => {
    const { win, deliver } = stubWindow()
    const manager = new PopupManager(ORIGIN)
    const first = start(manager, 'a')
    const second = start(manager, 'b')

    first.session.dispose()

    expect(win.close).not.toHaveBeenCalled()
    deliver({ type: 'SIGN_SUCCESS', id: 'b', payload: { signature: 'x' } })
    expect(second.handler).toHaveBeenCalledTimes(1)
    expect(first.handler).not.toHaveBeenCalled()

    second.session.dispose()
    expect(win.close).toHaveBeenCalledTimes(1)
  })

  it('tells a flow watching for a closed window that its window is gone, at once', () => {
    stubWindow()
    const manager = new PopupManager(ORIGIN)
    const first = start(manager, 'a')
    const onClosed = vi.fn(() => first.session.dispose())
    first.session.watchClose(onClosed)

    start(manager, 'b')

    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(first.session.closed).toBe(true)
  })

  it('a flow with no close watch stays alive for its other leg, and cannot post into the new flow', () => {
    const { win, deliver } = stubWindow()
    const manager = new PopupManager(ORIGIN)
    const first = start(manager, 'a')
    deliver({ type: 'READY' })

    start(manager, 'b')

    expect(first.session.closed).toBe(false)
    expect(() => first.session.send(MSG)).toThrow('Popup is not open')
    expect(win.postMessage).not.toHaveBeenCalled()
  })

  it('a blocked popup takes nothing from the flow that holds the window', () => {
    const { win, open, deliver } = stubWindow()
    const manager = new PopupManager(ORIGIN)
    const first = start(manager, 'a')
    const onClosed = vi.fn()
    first.session.watchClose(onClosed)

    open.mockImplementationOnce(() => null)
    const blocked = new PopupSession(manager)
    blocked.listen(() => 'b', vi.fn())
    expect(() => blocked.open('/wallet/sign')).toThrow('Popup blocked')
    blocked.dispose()

    expect(onClosed).not.toHaveBeenCalled()
    expect(win.close).not.toHaveBeenCalled()
    deliver({ type: 'SIGN_SUCCESS', id: 'a', payload: { signature: 'x' } })
    expect(first.handler).toHaveBeenCalledTimes(1)
    first.session.dispose()
  })
})
