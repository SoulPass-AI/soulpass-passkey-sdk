// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

describe('published package', () => {
  it('ships the MIT license text its manifest declares', () => {
    expect(pkg.license).toBe('MIT')
    expect(pkg.files).toContain('LICENSE')
    expect(readFileSync(new URL('LICENSE', root), 'utf8')).toMatch(/^MIT License\n\nCopyright \(c\) \d{4} /)
  })

  it('cannot be published while the copyright holder is a placeholder', () => {
    expect(pkg.scripts.prepublishOnly).toMatch(/^! grep -q '<COPYRIGHT HOLDER>' LICENSE && /)
  })
})
