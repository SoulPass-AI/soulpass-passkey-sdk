import type { PopupManager } from './popup-manager'
import type { SDKMessage, PopupMessage } from './types'
import { SoulPassError } from './errors'

/**
 * One request/response channel to a wallet popup. When to close it and whether a closed window is a failure are the
 * caller's policy.
 */
export class PopupSession {
  private readonly popup: PopupManager
  private ready = false
  private queued: SDKMessage | null = null
  private disposed = false
  private stopWatchdog: (() => void) | null = null
  private onClose: (() => void) | null = null
  private route: ((msg: PopupMessage) => void) | null = null
  private holdsWindow = false

  constructor(popup: PopupManager) {
    this.popup = popup
  }

  get closed(): boolean {
    return this.disposed
  }

  /** `matchId` is a callback because a batch's current id changes between sends. */
  listen(matchId: () => string | null, handler: (msg: PopupMessage) => void): void {
    this.route = (msg: PopupMessage) => {
      if (this.disposed) return
      if (msg.type === 'READY') {
        this.ready = true
        const pending = this.queued
        this.queued = null
        if (pending) this.popup.send(pending)
        return
      }
      if (!('id' in msg) || msg.id !== matchId()) return
      handler(msg)
    }
  }

  /**
   * Must run in the user-activation tick. The window is taken only if it opened, so a blocked popup costs the holding
   * flow nothing.
   */
  open(path: string): void {
    this.popup.open(path, () => this.evicted())
    this.holdsWindow = true
    if (this.route) this.popup.onMessage(this.route)
  }

  /** A window closed with the OS ✕ emits no postMessage. Not armed by flows with a second leg. */
  watchClose(onClosed: () => void): void {
    this.onClose = onClosed
    this.stopWatchdog = this.popup.watchClosed(() => {
      if (this.disposed) return
      this.onClose?.()
    })
  }

  /** Sends now or holds until READY; no-op once disposed; throws `POPUP_CLOSED` when the window is gone. */
  send(message: SDKMessage): void {
    if (this.disposed) return
    if (!this.holdsWindow) throw new SoulPassError('POPUP_CLOSED', 'Popup is not open')
    if (this.ready) this.popup.send(message)
    else this.queued = message
  }

  /**
   * Idempotent. `keepWindowOpen` detaches without closing the window, so an error the wallet is showing stays
   * readable.
   */
  dispose(options: { keepWindowOpen?: boolean } = {}): void {
    if (this.disposed) return
    this.disposed = true
    this.releaseWindow()
    if (!this.holdsWindow) return
    this.holdsWindow = false
    if (options.keepWindowOpen) this.popup.removeMessageHandler()
    else this.popup.close()
  }

  /** A later flow navigated the window and owns it now: this channel must not send to, listen on or close it. */
  private evicted(): void {
    if (this.disposed) return
    this.holdsWindow = false
    const onClose = this.onClose
    this.releaseWindow()
    onClose?.()
  }

  private releaseWindow(): void {
    this.queued = null
    this.onClose = null
    this.stopWatchdog?.()
    this.stopWatchdog = null
  }
}
