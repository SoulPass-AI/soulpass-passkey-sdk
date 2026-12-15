import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SoulPassWallet } from '../src/wallet'
import { PopupManager } from '../src/popup-manager'

// Runtime guardrail: an integration mistake that fails silently in production
// (popup downgraded to a tab) must announce itself in the console at the
// moment it happens.

describe('user-activation warning', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  let openSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window)
  })
  afterEach(() => {
    warnSpy.mockRestore()
    openSpy.mockRestore()
    delete (navigator as { userActivation?: unknown }).userActivation
  })

  function setActivation(isActive: boolean) {
    Object.defineProperty(navigator, 'userActivation', {
      value: { isActive },
      configurable: true,
    })
  }

  it('warns when open() runs without transient user activation', () => {
    setActivation(false)
    new PopupManager('https://soulpass.ai').open('/wallet/connect')
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy.mock.calls[0][0]).toMatch(/user activation/)
  })

  it('stays silent when activation is live', () => {
    setActivation(true)
    new PopupManager('https://soulpass.ai').open('/wallet/connect')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('stays silent on browsers without navigator.userActivation', () => {
    new PopupManager('https://soulpass.ai').open('/wallet/connect')
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

// Layering: `./payments` is an application layer above core. If core ever
// imports from it again, the wire types have drifted back into the feature
// module and `SoulPassWallet`'s public signatures split across two homes.
describe('module layering', () => {
  const CORE = [
    'types.ts', 'wallet.ts', 'index.ts', 'popup-manager.ts', 'protocol.ts',
    'protocol-entry.ts', 'sign-channel.ts', 'errors.ts', 'environment.ts',
    'encoding.ts', 'wallet-state.ts', 'payment-wire.ts',
  ]

  const read = async (file: string) => {
    const { readFile } = await import('node:fs/promises')
    return readFile(`${process.cwd()}/src/${file}`, 'utf8')
  }

  it('core never imports from the payments feature module', async () => {
    for (const file of CORE) {
      expect(await read(file), `${file} must not import from ./payments`)
        .not.toMatch(/from '\.\/payments/)
    }
  })

  it('keeps payment-wire runtime-free of peer dependencies', async () => {
    expect(await read('payment-wire.ts')).not.toMatch(/^import (?!type)/m)
  })
})
