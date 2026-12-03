/** `"10.5"` at 6 decimals → `"10500000"`; null if it cannot be represented exactly. */
export function decimalToAtomic(value: string, decimals: number): string | null {
  if (typeof value !== 'string' || !Number.isInteger(decimals) || decimals < 0) return null
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim())
  if (!match) return null
  const whole = match[1]
  const fraction = (match[2] ?? '').replace(/0+$/, '')
  if (fraction.length > decimals) return null
  return BigInt(whole + fraction.padEnd(decimals, '0')).toString()
}

/** EVM hex addresses compare case-insensitively (EIP-55 is only a checksum);
 * everything else (Solana base58) is case-sensitive. */
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/

export function sameAddress(a: string, b: string): boolean {
  if (EVM_ADDRESS.test(a) && EVM_ADDRESS.test(b)) return a.toLowerCase() === b.toLowerCase()
  return a === b
}
