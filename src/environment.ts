/**
 * WebAuthn is unavailable in some apps' embedded webviews. The UA list holds known-broken hosts only; hosts using
 * SFSafariViewController support passkeys.
 */
import { SoulPassError } from './errors'

const IN_APP_BROWSER_TOKENS: ReadonlyArray<readonly [RegExp, string]> = [
  [/MicroMessenger/i, 'WeChat'],
  [/FBAN|FBAV|FB_IAB/i, 'Facebook'],
  [/Instagram/i, 'Instagram'],
  [/\bLine\//i, 'LINE'],
  [/TikTok|musical_ly|Bytedance/i, 'TikTok'],
  [/Snapchat/i, 'Snapchat'],
]

export function detectInAppBrowser(userAgent?: string): string | null {
  const ua =
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  if (!ua) return null
  for (const [pattern, name] of IN_APP_BROWSER_TOKENS) {
    if (pattern.test(ua)) return name
  }
  return null
}

export class InAppBrowserError extends SoulPassError {
  readonly appName: string

  constructor(appName: string) {
    super(
      'IN_APP_BROWSER',
      `Passkey signing is not available inside the ${appName} in-app browser. ` +
        'Open this page in Safari (iOS) or Chrome (Android) to continue.',
    )
    this.name = 'InAppBrowserError'
    this.appName = appName
  }
}
