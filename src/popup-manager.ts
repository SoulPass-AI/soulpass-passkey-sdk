import type { SDKMessage, PopupMessage } from './types'
import { POPUP_WIDTH, POPUP_HEIGHT } from './types'
import { detectInAppBrowser, InAppBrowserError } from './environment'
import { SoulPassError } from './errors'

export class PopupManager {
  private walletOrigin: string
  private popup: Window | null = null
  private messageHandler: ((event: MessageEvent) => void) | null = null
  private evictHolder: (() => void) | null = null
  private counter = 0

  constructor(walletOrigin: string) {
    this.walletOrigin = walletOrigin
  }

  generateId(): string {
    return `sp_${Date.now()}_${++this.counter}`
  }

  getPopupFeatures(): string {
    const left = Math.round(window.screenX + (window.outerWidth - POPUP_WIDTH) / 2)
    const top = Math.round(window.screenY + (window.outerHeight - POPUP_HEIGHT) / 2)
    return `popup=yes,width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top}`
  }

  /**
   * All flows share one named window. `onEvicted` runs once when a later `open()` takes it; the evicted flow must
   * then not touch the window. A blocked `open()` evicts nobody.
   */
  open(path: string, onEvicted: () => void): Window {
    // The popup refuses to handshake without a pinned dApp origin, its postMessage target for signed results.
    const dAppOrigin =
      typeof window !== 'undefined' ? window.location.origin : ''
    if (!dAppOrigin) {
      throw new SoulPassError('NO_BROWSER', 'soulpass SDK requires a browser window.')
    }
    const inAppHost = detectInAppBrowser()
    if (inAppHost) {
      throw new InAppBrowserError(inAppHost)
    }
    // Losing user activation does not throw; the browser silently blocks the popup or opens a tab.
    const activation = (navigator as Navigator & {
      userActivation?: { isActive: boolean }
    }).userActivation
    if (activation && !activation.isActive) {
      console.warn(
        '[soulpass SDK] window.open() called without transient user activation — ' +
          'the browser may block the popup or downgrade it to a new tab. ' +
          'Call connect() / beginSign*() / beginPayment() synchronously inside a click or pointer ' +
          'event handler (not after an await, and not from an effect).',
      )
    }
    const sep = path.includes('?') ? '&' : '?'
    const url = `${this.walletOrigin}${path}${sep}origin=${encodeURIComponent(dAppOrigin)}`
    const features = this.getPopupFeatures()
    const popup = window.open(url, 'soulpass-wallet', features)
    if (!popup) {
      throw new SoulPassError('POPUP_BLOCKED', 'Popup blocked. Please allow popups for this site.')
    }
    const evict = this.evictHolder
    this.evictHolder = onEvicted
    this.popup = popup
    evict?.()
    return popup
  }

  send(message: SDKMessage): void {
    if (!this.popup || this.popup.closed) {
      throw new SoulPassError('POPUP_CLOSED', 'Popup is not open')
    }
    this.popup.postMessage(message, this.walletOrigin)
  }

  onMessage(handler: (message: PopupMessage) => void): void {
    this.removeMessageHandler()
    this.messageHandler = (event: MessageEvent) => {
      if (!this.popup || event.source !== this.popup) return
      if (event.origin !== this.walletOrigin) return
      if (typeof event.data !== 'object' || event.data === null) return
      handler(event.data as PopupMessage)
    }
    window.addEventListener('message', this.messageHandler)
  }

  removeMessageHandler(): void {
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler)
      this.messageHandler = null
    }
  }

  close(): void {
    this.removeMessageHandler()
    if (this.popup && !this.popup.closed) {
      this.popup.close()
    }
    this.popup = null
    this.evictHolder = null
  }

  get isOpen(): boolean {
    return this.popup !== null && !this.popup.closed
  }

  /** Closing a window emits no event to the opener, so poll. */
  watchClosed(onClosed: () => void, intervalMs = 500): () => void {
    const watchdog = setInterval(() => {
      if (!this.isOpen) onClosed()
    }, intervalMs)
    return () => clearInterval(watchdog)
  }
}
