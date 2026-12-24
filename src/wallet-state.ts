import type { Connection } from '@solana/web3.js'
import { MACHINE_WALLET_PROGRAM_ADDRESS } from './protocol'
import type { StatePda, StatePdaKey } from './types'
import { bytesEqual, isAllZero } from './wire-format/_bytes'
import {
  AUTHORITY_SLOT_SIZE,
  MAX_AUTHORITIES,
  WALLET_ACCOUNT_TAG,
  WALLET_HEADER_SIZE,
} from './wire-format/constants'
import { readKnownSlot, SigScheme, type WalletAuthoritySlot } from './wire-format/authority-slot'

export { SigScheme } from './wire-format/authority-slot'
export type { SigSchemeValue, WalletAuthoritySlot } from './wire-format/authority-slot'

/** `MachineWallet` header offsets; integers are LE. */
const OFFSET = {
  TAG: 0,
  BUMP: 1,
  WALLET_ID: 2,
  THRESHOLD: 34,
  AUTHORITY_COUNT: 35,
  NONCE: 36,
  CREATION_SLOT: 44,
  ROOT: 52,
  AUTHORITY_EPOCH: 86,
  PENDING_ROOT: 94,
  RECOVERY_ETA: 128,
  RECOVERY_THRESHOLD: 136,
  SESSION_NONCE: 137,
  GOVERNANCE_NONCE: 145,
} as const

const EMPTY_SLOT_SCHEME = 0xff

export function walletAccountSize(authorityCount: number): number {
  if (!Number.isInteger(authorityCount) || authorityCount < 0 || authorityCount > MAX_AUTHORITIES) {
    throw new RangeError(`walletAccountSize: authorityCount must be 0..=${MAX_AUTHORITIES}, got ${authorityCount}`)
  }
  return WALLET_HEADER_SIZE + authorityCount * AUTHORITY_SLOT_SIZE
}

export interface MachineWalletState {
  bump: number
  walletId: Uint8Array
  threshold: number
  authorityCount: number
  nonce: bigint
  sessionNonce: bigint
  governanceNonce: bigint
  creationSlot: bigint
  /** The root: alone may remove authorities, change the threshold, close the wallet and rotate the root. */
  root: WalletAuthoritySlot
  authorityEpoch: bigint
  pendingRoot: WalletAuthoritySlot | null
  /** First slot `ExecuteRecovery` is accepted; `0n` when `pendingRoot` is `null`. */
  recoveryEta: bigint
  /** Signatures `ProposeRecovery` needs; 0 = the spending `threshold`. */
  recoveryThreshold: number
  authorities: WalletAuthoritySlot[]
}

/** The wallet has no account yet; recoverable, since the popup creates it on first sign. */
export class WalletNotDeployedError extends Error {
  constructor(public readonly walletAddress: StatePda) {
    super(`MachineWallet not found: ${walletAddress}`)
    this.name = 'WalletNotDeployedError'
  }
}

const slotEqual = (a: WalletAuthoritySlot, b: WalletAuthoritySlot): boolean =>
  a.sigScheme === b.sigScheme && bytesEqual(a.pubkey, b.pubkey)

function isValidAuthorityKey({ sigScheme, pubkey }: WalletAuthoritySlot): boolean {
  if (sigScheme === SigScheme.MlDsa44) return true
  return pubkey[32] === 0 && !isAllZero(pubkey.subarray(0, 32))
}

/** Rejects whatever the program rejects, by throwing. A missing account is for the caller to detect. */
export function parseWalletState(data: Uint8Array): MachineWalletState {
  if (data.length < WALLET_HEADER_SIZE) {
    throw new Error(`MachineWallet account too small: ${data.length} < ${WALLET_HEADER_SIZE}`)
  }
  const tag = data[OFFSET.TAG]
  if (tag !== WALLET_ACCOUNT_TAG) {
    throw new Error(`Unsupported MachineWallet account tag ${tag}`)
  }

  const threshold = data[OFFSET.THRESHOLD]
  const authorityCount = data[OFFSET.AUTHORITY_COUNT]
  if (authorityCount < 1 || authorityCount > MAX_AUTHORITIES) {
    throw new Error(`Invalid authority_count: ${authorityCount} (expected 1..=${MAX_AUTHORITIES})`)
  }
  if (threshold < 1 || threshold > authorityCount) {
    throw new Error(`Invalid threshold: ${threshold} (expected 1..=${authorityCount})`)
  }

  // Exact length, so a stale tail slot can never shadow a live one.
  const expected = walletAccountSize(authorityCount)
  if (data.length !== expected) {
    const what = data.length < expected ? 'too small' : 'has trailing bytes'
    throw new Error(
      `MachineWallet account ${what}: ${data.length} != ${expected} for ${authorityCount} authorities`,
    )
  }

  const authorities: WalletAuthoritySlot[] = []
  for (let i = 0; i < authorityCount; i++) {
    const slot = readKnownSlot(data, WALLET_HEADER_SIZE + i * AUTHORITY_SLOT_SIZE, `authority slot ${i}`)
    if (!isValidAuthorityKey(slot)) {
      throw new Error(`Invalid authority pubkey in slot ${i}`)
    }
    authorities.push(slot)
  }

  const root = readKnownSlot(data, OFFSET.ROOT, 'root')
  if (!authorities.some((a) => slotEqual(a, root))) {
    throw new Error('MachineWallet root is not one of its authorities')
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const recoveryEta = view.getBigUint64(OFFSET.RECOVERY_ETA, true)
  const pendingOff = OFFSET.PENDING_ROOT
  let pendingRoot: WalletAuthoritySlot | null
  if (
    data[pendingOff] === EMPTY_SLOT_SCHEME &&
    isAllZero(data.subarray(pendingOff + 1, pendingOff + AUTHORITY_SLOT_SIZE))
  ) {
    if (recoveryEta !== 0n) {
      throw new Error(`MachineWallet has no pending root but recovery_eta is ${recoveryEta}`)
    }
    pendingRoot = null
  } else {
    pendingRoot = readKnownSlot(data, pendingOff, 'pending root')
  }

  const recoveryThreshold = data[OFFSET.RECOVERY_THRESHOLD]
  if (recoveryThreshold > authorityCount) {
    throw new Error(`Invalid recovery_threshold: ${recoveryThreshold} > authority_count ${authorityCount}`)
  }

  return {
    bump: data[OFFSET.BUMP],
    walletId: data.slice(OFFSET.WALLET_ID, OFFSET.WALLET_ID + 32),
    threshold,
    authorityCount,
    nonce: view.getBigUint64(OFFSET.NONCE, true),
    sessionNonce: view.getBigUint64(OFFSET.SESSION_NONCE, true),
    governanceNonce: view.getBigUint64(OFFSET.GOVERNANCE_NONCE, true),
    creationSlot: view.getBigUint64(OFFSET.CREATION_SLOT, true),
    root,
    authorityEpoch: view.getBigUint64(OFFSET.AUTHORITY_EPOCH, true),
    pendingRoot,
    recoveryEta,
    recoveryThreshold,
    authorities,
  }
}

export function isRoot(state: Pick<MachineWalletState, 'root'>, slot: WalletAuthoritySlot): boolean {
  return slotEqual(state.root, slot)
}

export function findAuthority(state: Pick<MachineWalletState, 'authorities'>, slot: WalletAuthoritySlot): number {
  return state.authorities.findIndex((a) => slotEqual(a, slot))
}

/**
 * Throws {@link WalletNotDeployedError} when the account does not exist. It must be owned by the MachineWallet
 * program: any other program can write the same layout under any contents.
 */
export async function getWalletState(
  connection: Connection,
  walletAddress: StatePdaKey,
): Promise<MachineWalletState> {
  const account = await connection.getAccountInfo(walletAddress, 'confirmed')
  // Anyone can send lamports to an undeployed PDA; with no data it is still not deployed.
  if (!account || !account.data || account.data.length === 0) {
    throw new WalletNotDeployedError(walletAddress.toBase58() as StatePda)
  }
  if (account.owner.toBase58() !== MACHINE_WALLET_PROGRAM_ADDRESS) {
    throw new Error(
      `getWalletState: ${walletAddress.toBase58()} is owned by ${account.owner.toBase58()}, not the MachineWallet program`,
    )
  }
  return parseWalletState(new Uint8Array(account.data))
}

/**
 * The nonce the next `Execute` will see; `0n` for an undeployed wallet, because `CreateWallet` initialises it to 0.
 * Other parse and ownership failures throw.
 */
export async function predictNextExecuteNonce(
  connection: Connection,
  walletAddress: StatePdaKey,
): Promise<bigint> {
  try {
    const state = await getWalletState(connection, walletAddress)
    return state.nonce
  } catch (e) {
    if (e instanceof WalletNotDeployedError) return 0n
    throw e
  }
}
