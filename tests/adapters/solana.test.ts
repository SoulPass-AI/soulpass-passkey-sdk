// @vitest-environment node
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { PublicKey } from '@solana/web3.js'
import { SoulPassWalletAdapter } from '../../src/adapters/solana'
import { TEST_STATE, TEST_VAULT } from '../helpers'

describe('SoulPassWalletAdapter', () => {
  it('has correct adapter metadata', () => {
    const adapter = new SoulPassWalletAdapter()
    expect(adapter.name).toBe('SoulPass')
    expect(adapter.url).toBe('https://soulpass.ai')
    expect(adapter.readyState).toBe('Installed')
    expect(adapter.connected).toBe(false)
    expect(adapter.publicKey).toBeNull()
  })

  it('shows the flame on ink in a dApp\'s wallet list', () => {
    const [head, body] = new SoulPassWalletAdapter().icon.split(',')
    const svg = Buffer.from(body, 'base64').toString()
    expect(head).toBe('data:image/svg+xml;base64')
    expect(svg).toMatch(/^<svg [^>]*aria-label="soulpass">.*fill="#1C1B1A".*fill="#FF7EB6".*<\/svg>$/s)
  })

  it('exposes Wallet Adapter interface methods', () => {
    const adapter = new SoulPassWalletAdapter({ network: 'devnet' })
    expect(typeof adapter.connect).toBe('function')
    expect(typeof adapter.disconnect).toBe('function')
    expect(typeof adapter.signTransaction).toBe('function')
    expect(typeof adapter.signMessage).toBe('function')
  })
})

describe('SoulPassWalletAdapter.sendTransaction — dApp input', () => {
  it('accepts an Anchor draft with a ComputeBudget prefix: budgets dropped, heap kept, v1 sent', async () => {
    const { ComputeBudgetProgram, Keypair, SystemProgram, Transaction } = await import('@solana/web3.js')
    const { SolanaTransaction, SOLANA_SIMULATION_RESOURCES } = await import('../../src/solana-transaction')
    const adapter = new SoulPassWalletAdapter({ network: 'devnet' })
    let sent: Uint8Array | undefined
    ;(adapter as unknown as { wallet: { signAndSendTransaction(b: Uint8Array): Promise<string> } }).wallet.signAndSendTransaction =
      async (bytes) => { sent = bytes; return 'sig' }
    const payer = Keypair.generate().publicKey
    const draft = new Transaction({ feePayer: payer, recentBlockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58() }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
      ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }),
      SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
    )
    const connection = { getAddressLookupTable: async () => { throw new Error('unused') }, getLatestBlockhash: async () => { throw new Error('unused') } }
    await expect(adapter.sendTransaction(draft, connection as never)).resolves.toBe('sig')
    const v1 = SolanaTransaction.deserialize(sent!)
    expect(v1.message.instructions()).toHaveLength(1)
    expect(v1.message.config).toEqual({ ...SOLANA_SIMULATION_RESOURCES, heapSize: 64 * 1024 })
  })

  it('advertises legacy, v0 and v1 input', () => {
    expect([...new SoulPassWalletAdapter().supportedTransactionVersions]).toEqual(['legacy', 0, 1])
  })
})

describe('SoulPassWalletAdapter.autoConnect — reload without a popup', () => {
  const KEY = 'soulpass:adapter-connection'
  const pair = { publicKey: TEST_VAULT, walletAddress: TEST_VAULT, accountAddress: TEST_STATE }
  let store: Map<string, string>

  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  function adapterWithPopup() {
    const adapter = new SoulPassWalletAdapter({ network: 'devnet' })
    const connect = vi.spyOn(adapter['wallet'], 'connect').mockImplementation(async () => adapter['wallet']['handleConnectSuccess'](pair as never))
    const onConnect = vi.fn()
    adapter.on('connect', onConnect)
    return { adapter, connect, onConnect }
  }

  it('reconnects what connect() stored, announces it once, and opens nothing', async () => {
    const first = adapterWithPopup()
    await first.adapter.connect()
    expect(first.onConnect).toHaveBeenCalledTimes(1)

    const reloaded = adapterWithPopup()
    await reloaded.adapter.autoConnect()
    expect(reloaded.connect).not.toHaveBeenCalled()
    expect(reloaded.onConnect).toHaveBeenCalledTimes(1)
    expect(reloaded.adapter.connected).toBe(true)
    expect(reloaded.adapter.publicKey?.toBase58()).toBe(TEST_VAULT)
    expect(reloaded.adapter.accountAddress?.toBase58()).toBe(TEST_STATE)
  })

  it('stays disconnected with nothing stored, and after disconnect()', async () => {
    const { adapter, connect } = adapterWithPopup()
    await adapter.autoConnect()
    expect(adapter.connected).toBe(false)
    await adapter.connect()
    await adapter.disconnect()
    const reloaded = adapterWithPopup()
    await reloaded.adapter.autoConnect()
    expect(reloaded.adapter.connected).toBe(false)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['another wallet in place of the vault', JSON.stringify({ ...pair, publicKey: TEST_STATE, walletAddress: TEST_STATE })],
    ['a value of another shape', '"x"'],
    ['text that is not JSON', '{'],
  ])('refuses %s', async (_name, stored) => {
    store.set(KEY, stored)
    const { adapter, onConnect } = adapterWithPopup()
    await adapter.autoConnect()
    expect(adapter.connected).toBe(false)
    expect(adapter.publicKey).toBeNull()
    expect(onConnect).not.toHaveBeenCalled()
  })

  it('connects for this page when storage is blocked', async () => {
    vi.stubGlobal('localStorage', undefined)
    const { adapter } = adapterWithPopup()
    await adapter.connect()
    expect(adapter.connected).toBe(true)
  })
})
