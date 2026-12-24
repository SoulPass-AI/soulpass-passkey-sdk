import { keccak_256 } from '@noble/hashes/sha3';
import { u16LE, concatBytes } from './_bytes';
import { base58ToPubkeyBytes } from './base58';

/** Must match `AccountEntry::FLAG_*` in the program. */
export const FLAG_WRITABLE = 0x01;
export const FLAG_EPHEMERAL_SIGNER = 0x02;

/** Shared with the ix encoding: the two must agree bit for bit. */
export function accountFlags(acc: InnerInstruction['accounts'][number]): number {
  let flags = 0;
  if (acc.isWritable) flags |= FLAG_WRITABLE;
  if (acc.isEphemeralSigner) flags |= FLAG_EPHEMERAL_SIGNER;
  return flags;
}

export interface InnerInstruction {
  programId: string;
  accounts: ReadonlyArray<{
    pubkey: string;
    isWritable: boolean;
    /** Set exactly when a matching bump is supplied in `ephemeralSignerBumps`. */
    isEphemeralSigner?: boolean;
  }>;
  data: Uint8Array;
}

/** Mirrors the program's `hash_inner_instructions`: each length precedes its data. */
export function computeInnerHash(
  innerInstructions: ReadonlyArray<InnerInstruction>,
): Uint8Array {
  const ixHashes: Uint8Array[] = [];

  for (const ix of innerInstructions) {
    const programIdBytes = base58ToPubkeyBytes(ix.programId);
    const parts: Uint8Array[] = [programIdBytes, u16LE(ix.accounts.length)];
    for (const acc of ix.accounts) {
      parts.push(base58ToPubkeyBytes(acc.pubkey));
      parts.push(Uint8Array.of(accountFlags(acc)));
    }
    parts.push(u16LE(ix.data.length));
    parts.push(ix.data);

    ixHashes.push(keccak_256(concatBytes(parts)));
  }

  return keccak_256(concatBytes(ixHashes));
}
