import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PopupManager } from '../src/popup-manager'

describe('PopupManager', () => {
  let manager: PopupManager

  beforeEach(() => {
    manager = new PopupManager('https://soulpass.ai')
  })

  afterEach(() => {
    manager.close()
  })

  it('generates unique request IDs', () => {
    const id1 = manager.generateId()
    const id2 = manager.generateId()
    expect(id1).not.toBe(id2)
    expect(id1).toMatch(/^sp_/)
  })

  it('computes popup features string', () => {
    const features = manager.getPopupFeatures()
    expect(features).toContain('width=420')
    expect(features).toContain('height=620')
    expect(features).toContain('popup=yes')
  })

  it('rejects messages from wrong origin', () => {
    const handler = vi.fn()
    manager.onMessage(handler)

    const event = new MessageEvent('message', {
      data: { type: 'READY' },
      origin: 'https://evil.com',
    })
    window.dispatchEvent(event)

    expect(handler).not.toHaveBeenCalled()
  })

  const fromPopup = (source: unknown, data: unknown) => {
    const event = new MessageEvent('message', { data, origin: 'https://soulpass.ai' })
    Object.defineProperty(event, 'source', { value: source })
    window.dispatchEvent(event)
  }

  it('accepts messages from its own popup at the wallet origin', () => {
    const popup = { closed: false, close: vi.fn(), focus: vi.fn(), postMessage: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    manager.open('https://soulpass.ai/wallet/connect')
    const handler = vi.fn()
    manager.onMessage(handler)

    fromPopup(popup, { type: 'READY' })
    expect(handler).toHaveBeenCalledWith({ type: 'READY' })

    // 审计 2026-12-02: right origin, wrong window; and a non-object payload.
    handler.mockClear()
    fromPopup({}, { type: 'READY' })
    fromPopup(popup, 'READY')
    fromPopup(popup, null)
    expect(handler).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('accepts nothing while no popup is open, even from the wallet origin with a null source', () => {
    const handler = vi.fn()
    manager.onMessage(handler)
    fromPopup(null, { type: 'READY' })
    expect(handler).not.toHaveBeenCalled()
  })
})
