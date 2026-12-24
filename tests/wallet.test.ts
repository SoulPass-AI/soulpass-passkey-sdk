import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SoulPassWallet } from '../src/wallet'
import { SoulPassError, isSoulPassError } from '../src/errors'
import {
  CHANNEL_ID_CHARS,
  setupPopupSpies,
  connectedWallet as connected,
  TEST_VAULT,
  TEST_STATE,
} from './helpers'

describe('SoulPassWallet', () => {
  let wallet: SoulPassWallet

  beforeEach(() => {
    wallet = new SoulPassWallet({ network: 'devnet' })
  })

  it('initializes as disconnected', () => {
    expect(wallet.connected).toBe(false)
    expect(wallet.publicKey).toBeNull()
    expect(wallet.walletAddress).toBeNull()
  })

  it('emits connect event', () => {
    const handler = vi.fn()
    wallet.on('connect', handler)

    const vault = '7xKXjJ8x9kN3mNpQrStuvWxY1zZ2aAbBcCdDeEfFgG'
    const acct = '4rL8RczAsg3MHfJkMPXN5pzGYrmE1EWQP6pJqBrxVo'
    wallet['handleConnectSuccess']({
      publicKey: vault,
      walletAddress: vault,
      accountAddress: acct,
    } as any)

    expect(handler).toHaveBeenCalledWith(vault)
    expect(wallet.connected).toBe(true)
    expect(wallet.publicKey).toBe(vault)
    expect(wallet.walletAddress).toBe(vault)
    expect(wallet.accountAddress).toBe(acct)
  })

  it('emits disconnect event', () => {
    const handler = vi.fn()
    wallet.on('disconnect', handler)

    const vault = '7xKXjJ8x9kN3mNpQrStuvWxY1zZ2aAbBcCdDeEfFgG'
    wallet['handleConnectSuccess']({
      publicKey: vault,
      walletAddress: vault,
      accountAddress: '4rL8RczAsg3MHfJkMPXN5pzGYrmE1EWQP6pJqBrxVo',
    } as any)
    wallet.disconnect()

    expect(handler).toHaveBeenCalled()
    expect(wallet.connected).toBe(false)
    expect(wallet.publicKey).toBeNull()
    expect(wallet.accountAddress).toBeNull()
  })

  it('throws on signTransaction when disconnected', async () => {
    await expect(wallet.signTransaction(new Uint8Array())).rejects.toThrow('Wallet not connected')
  })

  it('throws on signMessage when disconnected', async () => {
    await expect(wallet.signMessage(new Uint8Array())).rejects.toThrow('Wallet not connected')
  })

  it('removes event handler with off()', () => {
    const handler = vi.fn()
    wallet.on('disconnect', handler)
    wallet.off('disconnect', handler)

    wallet['handleConnectSuccess']({
      publicKey: 'test',
      walletAddress: 'test',
      accountAddress: 'test',
    } as any)
    wallet.disconnect()

    expect(handler).not.toHaveBeenCalled()
  })

  it('CONNECT carries only the network', () => {
    const w = new SoulPassWallet({ network: 'devnet' })
    const sendSpy = vi.spyOn(w['popup'], 'send').mockImplementation(() => {})
    vi.spyOn(w['popup'], 'open').mockImplementation(() => ({}) as Window)
    let onMessage: ((msg: any) => void) | null = null
    vi.spyOn(w['popup'], 'onMessage').mockImplementation((h) => {
      onMessage = h as typeof onMessage
    })
    vi.spyOn(w['popup'], 'close').mockImplementation(() => {})

    void w.connect()
    onMessage?.({ type: 'READY' })

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledWith({
      type: 'CONNECT',
      id: expect.any(String),
      payload: { network: 'devnet' },
    })
  })

  describe('beginSignTransaction (two-phase)', () => {
    it('opens the popup synchronously (preserves user gesture)', () => {
      const w = connected()
      const { openSpy } = setupPopupSpies(w)
      w.beginSignTransaction()
      expect(openSpy).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^/wallet/sign\\?channel=${CHANNEL_ID_CHARS}$`)),
        expect.any(Function),
      )
    })

    it('queues send() until popup READY arrives', () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const session = w.beginSignTransaction()

      void session.send(new Uint8Array([1, 2, 3]))
      expect(sendSpy).not.toHaveBeenCalled()

      getOnMessage()?.({ type: 'READY' })
      expect(sendSpy).toHaveBeenCalledTimes(1)
      const message = sendSpy.mock.calls[0][0] as { type: string; payload: Record<string, unknown> }
      expect(message.type).toBe('SIGN_TRANSACTION')
      expect(message.payload).toEqual({
        transaction: 'AQID',
        walletAddress: TEST_STATE,
        vaultIndex: 0,
        network: 'devnet',
      })
    })

    it('SIGN_MESSAGE names the wallet by its state PDA', () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      void w.beginSignMessage().send(new Uint8Array([1, 2, 3]))
      getOnMessage()?.({ type: 'READY' })
      const message = sendSpy.mock.calls[0][0] as { type: string; payload: Record<string, unknown> }
      expect(message.type).toBe('SIGN_MESSAGE')
      expect(message.payload).toEqual({ message: 'AQID', walletAddress: TEST_STATE, network: 'devnet' })
    })

    it('signMessage resolves with the bytes the popup signed, as one Uint8Array', async () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const signed = w.signMessage(new Uint8Array([1]))
      getOnMessage()?.({ type: 'READY' })
      const { id } = sendSpy.mock.calls[0][0] as { id: string }
      getOnMessage()?.({ type: 'SIGN_SUCCESS', id, payload: { signature: 'AwQF' } })
      await expect(signed).resolves.toEqual(new Uint8Array([3, 4, 5]))
    })

    it('sends immediately when send() is called after popup READY', () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const session = w.beginSignTransaction()

      getOnMessage()?.({ type: 'READY' })
      expect(sendSpy).not.toHaveBeenCalled()

      void session.send(new Uint8Array([1, 2, 3]))
      expect(sendSpy).toHaveBeenCalledTimes(1)
    })

    it('resolves with the signature on SIGN_SUCCESS', async () => {
      const w = connected()
      const { getOnMessage } = setupPopupSpies(w)
      const session = w.beginSignTransaction()
      getOnMessage()?.({ type: 'READY' })

      const promise = session.send(new Uint8Array([1, 2, 3]))
      const messageId = (
        vi.mocked(w['popup'].send).mock.calls[0][0] as { id: string }
      ).id
      getOnMessage()?.({
        type: 'SIGN_SUCCESS',
        id: messageId,
        payload: { signature: 'sigBase58' },
      })
      await expect(promise).resolves.toEqual({ signature: 'sigBase58' })
    })

    it('cancel() rejects a pending send() with CANCELLED', async () => {
      const w = connected()
      setupPopupSpies(w)
      const session = w.beginSignTransaction()
      const promise = session.send(new Uint8Array([1]))
      session.cancel('user closed')
      await expect(promise).rejects.toMatchObject({ code: 'CANCELLED' })
    })

    it('throws on a second send() — sessions are single-shot', async () => {
      const w = connected()
      const { getOnMessage } = setupPopupSpies(w)
      const session = w.beginSignTransaction()
      getOnMessage()?.({ type: 'READY' })

      void session.send(new Uint8Array([1]))
      await expect(session.send(new Uint8Array([2]))).rejects.toThrow(/single-shot/)
    })

    it('rejects send() on popup ERROR', async () => {
      const w = connected()
      const { getOnMessage } = setupPopupSpies(w)
      const session = w.beginSignTransaction()
      getOnMessage()?.({ type: 'READY' })

      const promise = session.send(new Uint8Array([1]))
      const messageId = (
        vi.mocked(w['popup'].send).mock.calls[0][0] as { id: string }
      ).id
      getOnMessage()?.({
        type: 'ERROR',
        id: messageId,
        payload: { code: 'USER_REJECTED', message: 'user said no' },
      })
      await expect(promise).rejects.toMatchObject({ code: 'USER_REJECTED', message: 'user said no' })
    })
  })

  describe('beginPaymentAuthorization (two-leg checkout)', () => {
    const intent = {
      id: 'pi_test',
      status: 'requires_confirmation' as const,
      presentment: { value: '1000000', decimals: 6, currency: 'USDC' },
      settlementOptions: [{
        id: 'pmo_sol',
        rail: 'solana_spl',
        network: 'SOLANA',
        chainType: 'SOLANA',
        chainId: 'devnet',
        assetAddress: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
        amount: { value: '1000000', decimals: 6, currency: 'USDC' },
        merchantReceives: { value: '1000000', decimals: 6, currency: 'USDC' },
        protocolFee: {
          basisPoints: 0,
          amount: { value: '0', decimals: 6, currency: 'USDC' },
          recipient: null,
        },
        recipient: TEST_VAULT,
      }],
      merchant: { id: 'merchant', name: 'Merchant' },
      createdAt: new Date().toISOString(),
    }

    it('opens /wallet/pay synchronously and keeps discovery + execution in one popup', async () => {
      const w = connected()
      const { openSpy, sendSpy, getOnMessage } = setupPopupSpies(w)
      const session = w.beginPaymentAuthorization()

      expect(openSpy).toHaveBeenCalledWith('/wallet/pay', expect.any(Function))
      const accountsPromise = session.getPaymentAccounts(intent, 'pdt_test_token')
      expect(sendSpy).not.toHaveBeenCalled()

      getOnMessage()?.({ type: 'READY' })
      expect(sendSpy).toHaveBeenCalledWith({
        type: 'PAYMENT_DISCOVER',
        id: expect.any(String),
        payload: { intent, displayToken: 'pdt_test_token' },
      })
      const id = (sendSpy.mock.calls[0][0] as { id: string }).id
      getOnMessage()?.({
        type: 'PAYMENT_ACCOUNTS',
        id,
        payload: {
          accounts: [{
            settlementOptionId: 'pmo_sol',
            payerAddress: TEST_VAULT,
            availableAmount: '2000000',
          }],
        },
      })
      await expect(accountsPromise).resolves.toHaveLength(1)

      const execution = {
        kind: 'solana_machine_wallet_transfer' as const,
        protocol: 'solana_machine_wallet_execute_v1' as const,
        network: 'SOLANA',
        account: TEST_VAULT,
        mint: intent.settlementOptions[0].assetAddress,
        recipient: TEST_VAULT,
        amount: '1000000',
        protocolFeeRecipient: null,
        protocolFeeAmount: '0',
        decimals: 6,
        submissionPath: '/v1/wallet/solana/tx/submit' as const,
      }
      const executePromise = session.execute(execution)
      expect(sendSpy).toHaveBeenLastCalledWith({
        type: 'PAYMENT_EXECUTE',
        id,
        payload: { execution },
      })
      getOnMessage()?.({
        type: 'PAYMENT_SUCCESS',
        id,
        payload: { transactionId: 'solana-signature' },
      })
      await expect(executePromise).resolves.toEqual({ transactionId: 'solana-signature' })
    })

    it('refuses execution before wallet-owned balance discovery completes', async () => {
      const w = connected()
      setupPopupSpies(w)
      const session = w.beginPaymentAuthorization()
      await expect(session.execute({} as any)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    })

    it('holds a between-legs wallet ERROR so the next leg gets the real code', async () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const session = w.beginPaymentAuthorization()
      getOnMessage()?.({ type: 'READY' })

      const accountsPromise = session.getPaymentAccounts(intent, 'pdt_test_token')
      const id = (sendSpy.mock.calls[0][0] as { id: string }).id
      getOnMessage()?.({
        type: 'PAYMENT_ACCOUNTS',
        id,
        payload: {
          accounts: [{
            settlementOptionId: 'pmo_sol',
            payerAddress: TEST_VAULT,
            availableAmount: '2000000',
          }],
        },
      })
      await accountsPromise

      getOnMessage()?.({
        type: 'ERROR',
        id,
        payload: { code: 'USER_REJECTED', message: 'payer declined' },
      })

      await expect(session.execute({} as any)).rejects.toMatchObject({
        code: 'USER_REJECTED',
      })
    })

    it('does not close the wallet window when the wallet reports a fatal ERROR', async () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const closeSpy = vi.mocked(w['popup'].close)
      const session = w.beginPaymentAuthorization()
      getOnMessage()?.({ type: 'READY' })

      const accountsPromise = session.getPaymentAccounts(intent, 'pdt_test_token')
      const id = (sendSpy.mock.calls[0][0] as { id: string }).id
      getOnMessage()?.({
        type: 'ERROR',
        id,
        payload: { code: 'PASSKEY_FAILED', message: 'ceremony failed' },
      })

      await expect(accountsPromise).rejects.toMatchObject({ code: 'PASSKEY_FAILED' })
      expect(closeSpy).not.toHaveBeenCalled()
    })

    describe('what an ending means depends on whether PAYMENT_EXECUTE was delivered', () => {
      const execution = {
        kind: 'solana_machine_wallet_transfer' as const,
        protocol: 'solana_machine_wallet_execute_v1' as const,
        network: 'SOLANA',
        account: TEST_VAULT,
        mint: intent.settlementOptions[0].assetAddress,
        recipient: TEST_VAULT,
        amount: '1000000',
        protocolFeeRecipient: null,
        protocolFeeAmount: '0',
        decimals: 6,
        submissionPath: '/v1/wallet/solana/tx/submit' as const,
      }

      async function executing(isOpen?: () => boolean) {
        const w = connected()
        const spies = setupPopupSpies(w, isOpen)
        const session = w.beginPaymentAuthorization()
        spies.getOnMessage()?.({ type: 'READY' })
        const accounts = session.getPaymentAccounts(intent, 'pdt_test_token')
        const id = (spies.sendSpy.mock.calls[0][0] as { id: string }).id
        spies.getOnMessage()?.({
          type: 'PAYMENT_ACCOUNTS',
          id,
          payload: { accounts: [{ settlementOptionId: 'pmo_sol', payerAddress: TEST_VAULT, availableAmount: '2000000' }] },
        })
        await accounts
        const executed = session.execute(execution)
        expect(spies.sendSpy).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'PAYMENT_EXECUTE' }))
        return { session, executed, id, emit: (msg: unknown) => spies.getOnMessage()?.(msg) }
      }

      it('closing the window during discovery is still a plain POPUP_CLOSED', async () => {
        vi.useFakeTimers()
        try {
          const w = connected()
          let open = true
          setupPopupSpies(w, () => open)
          const session = w.beginPaymentAuthorization()
          const accounts = session.getPaymentAccounts(intent, 'pdt_test_token')
          const expectation = expect(accounts).rejects.toMatchObject({ code: 'POPUP_CLOSED' })
          open = false
          await vi.advanceTimersByTimeAsync(1000)
          await expectation
        } finally {
          vi.useRealTimers()
        }
      })

      it('closing the window after execute reports the raw POPUP_CLOSED', async () => {
        vi.useFakeTimers()
        try {
          let open = true
          const { executed } = await executing(() => open)
          const expectation = expect(executed).rejects.toMatchObject({ code: 'POPUP_CLOSED' })
          open = false
          await vi.advanceTimersByTimeAsync(1000)
          await expectation
        } finally {
          vi.useRealTimers()
        }
      })

      it.each(['SIGN_FAILED', 'NETWORK_ERROR', 'BAD_REQUEST', 'PASSKEY_FAILED', 'UNKNOWN'])(
        'a %s after execute is reported as-is',
        async (code) => {
          const { executed, id, emit } = await executing()
          emit({ type: 'ERROR', id, payload: { code, message: 'broadcast then failed' } })
          await expect(executed).rejects.toMatchObject({ code })
        },
      )

      it('an explicit USER_REJECTED after execute stays a decline (sent before any signature)', async () => {
        const { executed, id, emit } = await executing()
        emit({ type: 'ERROR', id, payload: { code: 'USER_REJECTED', message: 'declined' } })
        await expect(executed).rejects.toMatchObject({ code: 'USER_REJECTED' })
      })

      it('a dApp cancel after execute rejects the pending leg', async () => {
        const { session, executed } = await executing()
        session.cancel('merchant navigated away')
        await expect(executed).rejects.toMatchObject({ code: 'CANCELLED' })
      })

      it('a PAYMENT_EXECUTE that never left (window already gone) is POPUP_CLOSED', async () => {
        const w = connected()
        const spies = setupPopupSpies(w)
        const session = w.beginPaymentAuthorization()
        spies.getOnMessage()?.({ type: 'READY' })
        const accounts = session.getPaymentAccounts(intent, 'pdt_test_token')
        const id = (spies.sendSpy.mock.calls[0][0] as { id: string }).id
        spies.getOnMessage()?.({
          type: 'PAYMENT_ACCOUNTS',
          id,
          payload: { accounts: [] },
        })
        await accounts
        spies.sendSpy.mockImplementation(() => {
          throw new SoulPassError('POPUP_CLOSED', 'Popup is not open')
        })
        await expect(session.execute(execution)).rejects.toMatchObject({ code: 'POPUP_CLOSED' })
      })
    })

    it('maps a popup ERROR code outside the inventory to UNKNOWN', async () => {
      const w = connected()
      const { sendSpy, getOnMessage } = setupPopupSpies(w)
      const session = w.beginPaymentAuthorization()
      getOnMessage()?.({ type: 'READY' })
      const accounts = session.getPaymentAccounts(intent, 'pdt_test_token')
      const id = (sendSpy.mock.calls[0][0] as { id: string }).id
      getOnMessage()?.({ type: 'ERROR', id, payload: { code: 'SOMETHING_NEW', message: 'x' } })
      const err = await accounts.catch((e: unknown) => e)
      expect(err).toMatchObject({ code: 'UNKNOWN' })
      expect(isSoulPassError(err)).toBe(true)
      expect((err as Error).message).toContain('SOMETHING_NEW')
    })

    it('opens checkout while disconnected so /wallet/pay can authenticate in place', () => {
      const w = new SoulPassWallet({ network: 'devnet' })
      const { openSpy } = setupPopupSpies(w)
      expect(() => w.beginPaymentAuthorization()).not.toThrow()
      expect(openSpy).toHaveBeenCalledWith('/wallet/pay', expect.any(Function))
    })
  })

  describe('connect() popup-close watchdog', () => {
    it('rejects with POPUP_CLOSED when the user closes the connect popup', async () => {
      vi.useFakeTimers()
      try {
        const w = new SoulPassWallet({ network: 'devnet' })
        let open = true
        setupPopupSpies(w, () => open)

        const promise = w.connect()
        const expectation = expect(promise).rejects.toMatchObject({ code: 'POPUP_CLOSED' })
        open = false
        await vi.advanceTimersByTimeAsync(1000)
        await expectation
        expect(w.connected).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not reject after a successful connect (watchdog cleared)', async () => {
      vi.useFakeTimers()
      try {
        const w = new SoulPassWallet({ network: 'devnet' })
        let open = true
        const { getOnMessage } = setupPopupSpies(w, () => open)

        const promise = w.connect()
        getOnMessage()?.({ type: 'READY' })
        const messageId = (
          vi.mocked(w['popup'].send).mock.calls[0][0] as { id: string }
        ).id
        const vault = '7xKXjJ8x9kN3mNpQrStuvWxY1zZ2aAbBcCdDeEfFgG'
        getOnMessage()?.({
          type: 'CONNECT_SUCCESS',
          id: messageId,
          payload: {
            publicKey: vault,
            walletAddress: vault,
            accountAddress: '4rL8RczAsg3MHfJkMPXN5pzGYrmE1EWQP6pJqBrxVo',
          },
        })
        await expect(promise).resolves.toMatchObject({ walletAddress: vault })

        open = false
        await vi.advanceTimersByTimeAsync(2000)
        expect(w.connected).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('walletUrl normalization', () => {
    it('reduces a URL with a trailing slash or path to its origin', () => {
      const w = new SoulPassWallet({ walletUrl: 'https://soulpass.ai/some/path/' })
      expect(w['popup']['walletOrigin']).toBe('https://soulpass.ai')
    })

    it('refuses plaintext wallet URLs outside localhost', () => {
      expect(() => new SoulPassWallet({ walletUrl: 'http://soulpass.ai' })).toThrow(/HTTPS/)
      expect(() => new SoulPassWallet({ walletUrl: 'not a url' })).toThrow(/valid URL/)
    })

    it('allows http on loopback for local popup development', () => {
      const w = new SoulPassWallet({ walletUrl: 'http://localhost:3000/' })
      expect(w['popup']['walletOrigin']).toBe('http://localhost:3000')
    })
  })

  describe('restoreSession trust boundary', () => {
    const base = { publicKey: TEST_VAULT, walletAddress: TEST_VAULT, accountAddress: TEST_STATE }

    it('rejects malformed base58, a publicKey mismatch, and a vault that is not the state PDA\'s main vault', () => {
      const w = new SoulPassWallet()
      const forged = { ...base, publicKey: TEST_STATE, walletAddress: TEST_STATE, accountAddress: TEST_VAULT } as any
      expect(() => w.restoreSession(forged)).toThrow(/not the main vault of accountAddress/)
      expect(() => w.restoreSession({ ...base, walletAddress: 'not-base58!' } as any)).toThrow()
      expect(() => w.restoreSession({ ...base, accountAddress: 'abc' } as any)).toThrow(RangeError)
      expect(() => w.restoreSession({ ...base, publicKey: TEST_STATE } as any)).toThrow(TypeError)
      expect(() => w.restoreSession({ ...base, accountAddress: TEST_VAULT } as any)).toThrow(TypeError)
      expect(w.connected).toBe(false)
    })

    it('what connect() resolves with restores after a reload — the two addresses, no credential', async () => {
      const w = new SoulPassWallet({ network: 'devnet' })
      const { getOnMessage } = setupPopupSpies(w)
      const promise = w.connect()
      getOnMessage()?.({ type: 'READY' })
      const id = (vi.mocked(w['popup'].send).mock.calls[0][0] as { id: string }).id
      getOnMessage()?.({ type: 'CONNECT_SUCCESS', id, payload: base })
      const result = await promise
      expect(result).toEqual(base)

      const reloaded = new SoulPassWallet()
      reloaded.restoreSession(result)
      expect(reloaded.connected).toBe(true)
      expect(reloaded.walletAddress).toBe(TEST_VAULT)
    })
  })
})
