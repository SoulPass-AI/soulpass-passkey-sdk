import { DEFAULT_WALLET_URL } from './types'

/** Wallet origin → API base; unknown hosts (local dev) assume a same-origin `/api` proxy. */
export function deriveApiUrl(walletUrl: string): string {
  const url = new URL(walletUrl)
  if (url.hostname === 'soulpass.ai') return 'https://api.soulpass.ai/api'
  const envMatch = url.hostname.match(/^(test|uat)\.soulpass\.ai$/)
  if (envMatch) return `https://api-${envMatch[1]}.soulpass.ai/api`
  return `${url.origin}/api`
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Reduces to the exact `MessageEvent.origin`, or every reply is silently dropped. Plain HTTP only on loopback. */
export function normalizeWalletOrigin(walletUrl: string): string {
  let url: URL
  try {
    url = new URL(walletUrl)
  } catch {
    throw new TypeError(`[soulpass SDK] walletUrl is not a valid URL: ${walletUrl}`)
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new TypeError(
      '[soulpass SDK] walletUrl must use HTTPS (HTTP is allowed only on localhost).',
    )
  }
  return url.origin
}

export function resolveWalletEndpoints(
  config: { walletUrl?: string; apiUrl?: string },
): { walletOrigin: string; apiUrl: string } {
  const walletOrigin = normalizeWalletOrigin(config.walletUrl ?? DEFAULT_WALLET_URL)
  return { walletOrigin, apiUrl: config.apiUrl ?? deriveApiUrl(walletOrigin) }
}
