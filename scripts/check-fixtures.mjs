#!/usr/bin/env node
/**
 * Checks the copied vector fixtures against their source repos (the program's own, never another client's copy). A
 * source whose sibling checkout is absent is skipped.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const here = resolve(new URL('.', import.meta.url).pathname)
const localFixtures = resolve(here, '../tests/fixtures')
const programVectors = resolve(here, '../../machine-wallet/program/tests/vectors')
const swiftFixtures = resolve(here, '../../soulpass-swift-sdk/Tests/SoulPassKitTests/Fixtures')

const SHARED = [
  ['signed_message_kat.json', programVectors, 'machine-wallet'],
  ['session_data_kat.json', programVectors, 'machine-wallet'],
  ['layout_kat.json', programVectors, 'machine-wallet'],
  ['solana-v1.json', swiftFixtures, 'soulpass-swift-sdk'],
  ['solana-v2-ml-dsa-44-tx.json', swiftFixtures, 'soulpass-swift-sdk'],
]

const problems = []
const skipped = new Set()
let verified = 0
for (const [f, dir, source] of SHARED) {
  if (!existsSync(dir)) {
    skipped.add(source)
    continue
  }
  const local = resolve(localFixtures, f)
  const canonical = resolve(dir, f)
  if (!existsSync(local)) problems.push(`missing local fixture: ${f}`)
  else if (!existsSync(canonical)) problems.push(`missing in ${source} (was it renamed?): ${f}`)
  else if (!readFileSync(local).equals(readFileSync(canonical))) problems.push(`content differs from ${source}: ${f}`)
  else verified++
}

for (const source of skipped) console.log(`check-fixtures: sibling ${source} checkout not found — its fixtures skipped`)

if (problems.length > 0) {
  console.error('check-fixtures: shared fixtures out of sync with their source of truth')
  for (const p of problems) console.error(`  - ${p}`)
  console.error('fix: re-copy the canonical file so every suite reads identical vectors')
  process.exit(1)
}

console.log(`check-fixtures: ${verified} shared fixtures verified in sync`)
