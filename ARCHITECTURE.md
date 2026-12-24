# Architecture — @soulpass/passkey-sdk

Internal notes: where this SDK sits in the soulpass system and the wire formats it owns. **Integrating a dApp? Start with
[README.md](./README.md) instead — you don't need anything on this page.**

The SDK is two things: the browser half of the soulpass popup (a site opens it, a person approves there), and the
**TypeScript source of truth for the MachineWallet wire formats**. It holds no key and derives none: the popup,
`soulpass-ai`, derives the keys and signs.

## Who signs

A `MachineWallet` owner is an authority slot, 33 bytes under one of two schemes:

| Scheme | Number | Key | Slot |
|---|---|---|---|
| Ed25519 | 1 | an Ed25519 key | the 32-byte key, then `0x00` |
| ML-DSA-44 | 3 | the key a seed derives: a passkey's, a machine key's or a card's | `SHA-256(public key) ‖ bump` |

On chain a passkey and a machine key look alike; only the account's directory says which passkey holds a slot. A slot of
any other scheme makes the account unreadable (`parseWalletState` throws).

An ML-DSA-44 owner signs the whole v2 transaction as a SIMD-0759 typed signer, and a `ProvideSignerEvidence` instruction
states which operation message it signs. Being a signer is a property of the transaction: whoever compiles one with
instructions from elsewhere must refuse those that name the signer (`soulpass-ai` `operationInstructions`).

## Entries

Seven entries (`tsup.config.ts`), split by audience so that a dApp's autocomplete is free of protocol internals and
`@solana/wallet-adapter-base`, an optional peer, stays out of the main bundle:

- **`.`** — `SoulPassWallet`: two-phase signing sessions (`begin*()` synchronously inside the click handler, which keeps the
  user activation; `session.send(bytes)` after the transaction is built), typed errors, in-app-browser detection, and the
  branded PDA types: `VaultPda` and `StatePda` make "a vault where a state PDA belongs" a compile error. Stamp them with
  `validateVaultPda` / `validateStatePda`.
- **`./react`** — `SoulPassProvider` + `useSoulPass()`; the connection persists in sessionStorage.
- **`./solana-adapter`** — `SoulPassWalletAdapter`. `signTransaction()` throws by design: soulpass signs and submits in one
  step, so a dApp uses `sendTransaction`.
- **`./payments`**, **`./payments-react`** — PaymentIntent checkout above a chain-neutral wallet port. It never imports a
  transaction builder: the payment API returns semantic instructions and the wallet submits them its own way
  ([PAYMENTS.md](./PAYMENTS.md)).
- **`./solana-transaction`** — the Solana transaction formats, below.
- **`./protocol`** — what a wallet client needs of the program: PDAs, account decoders, operation messages, instruction data
  with their account tables. Only what a consumer calls is exported; the rest of `src/wire-format` is there to be held to the
  shared vectors.

Owner-join ceremonies are not here: `soulpass-ai/lib/wallet/devices/owner-join.ts` and the Swift SDK's `OwnerJoin.swift`.

## MachineWallet accounts

One layout per account kind, told apart by byte 0; a layout this package does not know is refused, never migrated.

- **Wallet (`'W'`, 0x57)** — a 153-byte header, then `authority_count` 34-byte slots. It stores no vault: vault `i` (u16) is the
  PDA `[machine_vault, wallet, i LE]`, and vault 0 (`MAIN_VAULT_INDEX`) is the owner's main account. Offsets:
  `src/wallet-state.ts`.
- **Session (`'T'`, 0x54)** — a 112-byte header, the allowed programs, the cash budgets and a 16-slot sleeve. `isSessionLive`
  mirrors the program: not revoked, live through the expiry slot, same wallet creation slot and authority epoch. Pairing a
  session with its wallet account is the caller's job. Offsets: `src/wire-format/session-state.ts`.

The wallet keeps three nonces, funds (N), session (S) and governance (G), and each session a generation. Every signed message
binds exactly one, and every `compute*Message` takes it under its own name. `RevokeSession` binds the session's `createdSlot`,
which a renewal keeps; `CancelRecovery` binds the pending proposal.

`encodeExecute` returns the signed `operationHash`, the instruction data and the vault from one operation value, so the three
cannot disagree. A builder validates widths and ranges and throws `RangeError`; one that acts on a vault takes the vault index
with no default.

## Shared vectors

The bytes below must be the same in TypeScript, Swift and Rust. The side that owns a format generates its vectors, every
consumer copies them byte for byte and tests against them, and `scripts/check-fixtures.mjs` (in `npm test`) compares the copies
here with the sibling checkouts. A new shared format gets a vector file, not a comment naming the other implementation.

| Format | Here | Vectors |
|---|---|---|
| Operation messages: envelope, tags, payloads | `src/wire-format/signed-message.ts`, `authority-messages.ts`, `operation-hash.ts` | `signed_message_kat.json`, from the program: every operation on three deployments |
| Session data hash | `src/wire-format/session.ts` | `session_data_kat.json`, from the program |
| Account layouts, instruction data, an ML-DSA-44 owner's slot and address | `src/wallet-state.ts`, `src/wire-format/` | `layout_kat.json`, from the program |
| Solana v1 and v2 transactions | `src/solana-transaction.ts` | `solana-v1.json`, `solana-v2-ml-dsa-44-tx.json`, from soulpass-swift-sdk |
| The text a site asks a person to sign | `src/wire-format/message-domain.ts` | `message-domain-vectors.json`, owned here; `soulpass-ai` copies it |
| A message signature, and who may sign for an address | `src/wire-format/message-signature.ts`, `src/message-verify.ts` | `message-signature-vectors.json`, owned here; the backend that verifies sign-in messages copies it |

Not covered by a shared vector: the ephemeral signer PDAs (`src/ephemeral-signers.ts`), the 1,500-slot window of an
AddAuthority ceremony (`src/protocol.ts`), and the PaymentIntent shapes (`src/payment-wire.ts`), which mirror the payment
backend. Of a PaymentIntent the SDK checks shape and consistency between calls; the issuer's arithmetic stays with the issuer,
because re-checking it here would turn every new fee model into a release and protect nobody from the issuer itself.

## Solana transactions

`./solana-transaction` uses the Solana Kit compiler and codec with web3.js instruction and RPC types.

**A machine wallet's transaction is v2 when an ML-DSA-44 key signs, else v1.** Both inline every account (≤ 64) and carry the CU
limit, the loaded-accounts limit, the total priority fee in lamports and an optional heap in the message; ComputeBudget
instructions and lookup tables are rejected. v1 may take 4,096 bytes. v2 (SIMD-0759) is the same message under version byte `0x82`
with each signature prefixed by its scheme; it may take 8,192 bytes where SIMD-0742 is active. What does not fit is a
`SolanaTransactionCapacityError`, never a split or a downgrade.

`SolanaTransaction.deserialize` reads both and binds every ML-DSA-44 public key to the signer address it stands for
(`solanaTypedSignerAddress`) without verifying its signature; `addTypedSignature` checks only the length. `id()` is what the
cluster knows a transaction by: the first signature in v1, `BLAKE3("solana-tx-message-v1" ‖ message)` as lowercase hex in v2.

A transaction is compiled at the simulation's ceilings, then measured (`optimizeV1Transaction`, `optimizeV2Transaction`), then
signed: the signatures cover its limits, so an already signed one cannot be measured. Measuring simulates the whole envelope and
keeps 10% of CU and loaded data in reserve; `computeUnitHeadroom` adds a fixed amount for programs whose CU varies more. A
missing measurement fails closed. The priority fee is `ceil(price × CU / 1e6)`, at most `MAX_PRIORITY_FEE_LAMPORTS`, where the
price is the caller's or an estimate for the writable accounts.

**External wallets negotiate.** `compileExternalWalletTransaction` picks v1 when the wallet offers it, else v0, else legacy, before
any signature; for v0 and legacy it appends the ComputeBudget instructions and holds the 1,232-byte limit.

**dApp input accepts legacy, v0 and v1**, unsigned. `normalizeDappTransaction` resolves v0 lookup tables over RPC, drops the
dApp's CU and fee settings, keeps a heap request, and returns the draft the wallet wraps in an Execute.

## Distribution

Not published to npm. Consumers commit a copy of the built `dist/` and `package.json` under `vendor/soulpass-passkey-sdk/` and
depend on it with `file:`: `npm run build` here, copy both, commit there. Copies are resynced independently, so a consumer can lag
this repository (its `vendor/soulpass-passkey-sdk/package.json` says which version it holds). `soulpass-ai` compares its copy with
this checkout in `npm test` (`scripts/check-vendor-sdk.mjs`).
