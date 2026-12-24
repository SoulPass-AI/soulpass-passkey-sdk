/**
 * `keccak256(len(envelope) u8 || envelope || len(domain) u8 || domain || len(tag) u8 || tag || payload…)`. Payload
 * fields have no prefixes, so every one must be fixed-width.
 */

import { keccak_256 } from '@noble/hashes/sha3';
import { concatBytes, requireByte } from './_bytes';

/** The deployment a signature is scoped to; the chain rejects a signature made for another. */
export type MachineWalletDeployment = 'local' | 'devnet' | 'mainnet';

export const SIGNED_MESSAGE_ENVELOPE = new TextEncoder().encode(
  'machine_wallet_signed_message_v1',
);

const DEPLOYMENT_DOMAINS: Record<MachineWalletDeployment, Uint8Array> = {
  local: new TextEncoder().encode('machine_wallet_local_v1'),
  devnet: new TextEncoder().encode('machine_wallet_devnet_v1'),
  mainnet: new TextEncoder().encode('machine_wallet_mainnet_v1'),
};

/** Throws on an unknown deployment rather than defaulting. */
export function deploymentDomain(deployment: MachineWalletDeployment): Uint8Array {
  const domain = DEPLOYMENT_DOMAINS[deployment];
  if (domain === undefined) {
    throw new RangeError(
      `unknown MachineWallet deployment: ${String(deployment)}. ` +
        `Expected one of: ${Object.keys(DEPLOYMENT_DOMAINS).join(', ')}.`,
    );
  }
  return domain;
}

function lengthPrefixed(segment: Uint8Array, label: string): Uint8Array[] {
  return [requireByte(segment.length, `${label} length`), segment];
}

export function hashSignedMessage(args: {
  deployment: MachineWalletDeployment;
  tag: Uint8Array;
  payloadParts: ReadonlyArray<Uint8Array>;
}): Uint8Array {
  const domain = deploymentDomain(args.deployment);
  return keccak_256(
    concatBytes([
      ...lengthPrefixed(SIGNED_MESSAGE_ENVELOPE, 'envelope'),
      ...lengthPrefixed(domain, 'deployment domain'),
      ...lengthPrefixed(args.tag, 'instruction tag'),
      ...args.payloadParts,
    ]),
  );
}
