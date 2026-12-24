/**
 * `<SoulPassProvider>` / `useSoulPass()`. Call the `beginSign*` functions directly in a click handler, never after an
 * `await`, or the browser blocks the popup.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { SoulPassWallet } from '../wallet'
import type {
  BatchSignTransactionSession,
  SignMessageSession,
  SignTransactionSession,
  SoulPassWalletConfig,
  StatePda,
  VaultPda,
} from '../types'

interface PersistedConnection {
  publicKey: VaultPda
  walletAddress: VaultPda
  accountAddress: StatePda
}

export interface SoulPassContextValue {
  wallet: SoulPassWallet
  connected: boolean
  connecting: boolean
  walletAddress: VaultPda | null
  accountAddress: StatePda | null
  error: Error | null
  connect: () => Promise<void>
  disconnect: () => void
  beginSignTransaction: () => SignTransactionSession
  beginSignMessage: () => SignMessageSession
  beginBatchSignTransaction: () => BatchSignTransactionSession
}

const SoulPassContext = createContext<SoulPassContextValue | null>(null)

export interface SoulPassProviderProps {
  config?: SoulPassWalletConfig
  /** Persist the connection (addresses only) to sessionStorage and restore it on reload (default true). */
  persist?: boolean
  storageKey?: string
  children: ReactNode
}

function readPersisted(key: string): PersistedConnection | null {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as PersistedConnection) : null
  } catch {
    // Corrupt JSON or blocked storage means signed out; never throw during bootstrap.
    return null
  }
}

function writePersisted(key: string, conn: PersistedConnection): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(conn))
  } catch {
  }
}

export function SoulPassProvider({
  config,
  persist = true,
  storageKey,
  children,
}: SoulPassProviderProps) {
  // Config is captured on first render; remount (e.g. via `key`) to change network.
  const walletRef = useRef<SoulPassWallet | null>(null)
  if (walletRef.current === null) {
    walletRef.current = new SoulPassWallet(config)
  }
  const wallet = walletRef.current

  const key = storageKey ?? 'soulpass:connection'

  const [connection, setConnection] = useState<PersistedConnection | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  useEffect(() => {
    if (!persist || typeof window === 'undefined') return
    if (wallet.connected) return
    const saved = readPersisted(key)
    if (!saved) return
    try {
      wallet.restoreSession(saved)
    } catch {
      sessionStorage.removeItem(key)
      return
    }
    // Write back what the wallet validated, not `saved`: stored JSON is untrusted.
    const restored: PersistedConnection = {
      publicKey: wallet.walletAddress!,
      walletAddress: wallet.walletAddress!,
      accountAddress: wallet.accountAddress!,
    }
    writePersisted(key, restored)
    setConnection(restored)
  }, [])

  useEffect(() => {
    const onDisconnect = () => {
      setConnection(null)
      if (persist && typeof window !== 'undefined') sessionStorage.removeItem(key)
    }
    wallet.on('disconnect', onDisconnect)
    return () => wallet.off('disconnect', onDisconnect)
  }, [wallet, persist, key])

  const connect = useCallback(async () => {
    setError(null)
    setConnecting(true)
    try {
      const result = await wallet.connect()
      const next: PersistedConnection = {
        publicKey: result.publicKey,
        walletAddress: result.walletAddress,
        accountAddress: result.accountAddress,
      }
      setConnection(next)
      if (persist && typeof window !== 'undefined') writePersisted(key, next)
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
      throw err
    } finally {
      setConnecting(false)
    }
  }, [wallet, persist, key])

  const disconnect = useCallback(() => {
    wallet.disconnect()
  }, [wallet])

  // Not wrapped in anything async: the call must stay in the click's tick.
  const beginSignTransaction = useCallback(
    () => wallet.beginSignTransaction(),
    [wallet],
  )
  const beginSignMessage = useCallback(() => wallet.beginSignMessage(), [wallet])
  const beginBatchSignTransaction = useCallback(
    () => wallet.beginBatchSignTransaction(),
    [wallet],
  )

  const value = useMemo<SoulPassContextValue>(
    () => ({
      wallet,
      connected: connection !== null,
      connecting,
      walletAddress: connection?.walletAddress ?? null,
      accountAddress: connection?.accountAddress ?? null,
      error,
      connect,
      disconnect,
      beginSignTransaction,
      beginSignMessage,
      beginBatchSignTransaction,
    }),
    [
      wallet,
      connection,
      connecting,
      error,
      connect,
      disconnect,
      beginSignTransaction,
      beginSignMessage,
      beginBatchSignTransaction,
    ],
  )

  return <SoulPassContext.Provider value={value}>{children}</SoulPassContext.Provider>
}

export function useSoulPass(): SoulPassContextValue {
  const ctx = useContext(SoulPassContext)
  if (ctx === null) {
    throw new Error(
      'useSoulPass must be used inside <SoulPassProvider> — wrap your app root with it.',
    )
  }
  return ctx
}
