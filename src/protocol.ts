export const MACHINE_WALLET_PROGRAM_ADDRESS = 'SouLi11jcPZGRS1yBfJDxcrDAWHNvJeSwph8pxZWzYw';

export const MAX_SLOT_WINDOW = 150n;

export const SOLANA_SLOT_MS = 400;

/**
 * Longer than the ordinary window: an add spans two devices and two human steps. Safe because only the possession
 * proof waits, and it authorizes nothing by itself.
 */
export const ADD_AUTHORITY_CEREMONY_SLOT_WINDOW = 1_500n;
