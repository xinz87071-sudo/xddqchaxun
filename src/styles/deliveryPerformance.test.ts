import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const css = fs.readFileSync(path.join(sourceRoot, 'src/index.css'), 'utf8')
const nginx = fs.readFileSync(path.join(sourceRoot, 'deploy/nginx/wendingtai.conf'), 'utf8')

describe('production delivery performance', () => {
  it('serves a compact Source Han Sans web subset', () => {
    const fontPath = path.join(sourceRoot, 'public/fonts/SourceHanSansSC-Web.woff2')
    expect(css).toContain("url('/fonts/SourceHanSansSC-Web.woff2')")
    expect(fs.statSync(fontPath).size).toBeLessThan(1_500_000)
  })

  it('compresses text assets and caches immutable build outputs', () => {
    expect(nginx).toContain('gzip on;')
    expect(nginx).toContain('gzip_types text/plain text/css application/javascript application/json')
    expect(nginx).toContain('location ~* ^/assets/.*\\.(?:js|css)$')
    expect(nginx).toContain('expires 1y;')
    expect(nginx).toContain('location = /index.html')
    expect(nginx).toContain('expires -1;')
  })
})
