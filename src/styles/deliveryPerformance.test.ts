import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const css = fs.readFileSync(path.join(sourceRoot, 'src/index.css'), 'utf8')
const nginx = fs.readFileSync(path.join(sourceRoot, 'deploy/nginx/wendingtai.conf'), 'utf8')
const nginxProxy = fs.readFileSync(path.join(sourceRoot, 'deploy/nginx/wendingtai-proxy.conf'), 'utf8')
const caddy = fs.readFileSync(path.join(sourceRoot, 'deploy/caddy/Caddyfile'), 'utf8')
const indexHtml = fs.readFileSync(path.join(sourceRoot, 'index.html'), 'utf8')
const vite = fs.readFileSync(path.join(sourceRoot, 'vite.config.ts'), 'utf8')

describe('production delivery performance', () => {
  it('serves a compact Source Han Sans web subset', () => {
    const fontPath = path.join(sourceRoot, 'public/fonts/SourceHanSansSC-Web.woff2')
    expect(css).toContain("url('/fonts/SourceHanSansSC-Web.woff2')")
    expect(fs.statSync(fontPath).size).toBeLessThan(1_500_000)
  })

  it('prefers complete system CJK fonts before the compact fallback subset', () => {
    const bodyFont = css.match(/--font:\s*([^;]+);/)?.[1] || ''
    const headingFont = css.match(/--font-heading:\s*([^;]+);/)?.[1] || ''
    for (const fontStack of [bodyFont, headingFont]) {
      expect(fontStack).toContain("'Microsoft YaHei UI'")
      expect(fontStack).toContain("'Source Han Sans SC Local'")
      expect(fontStack.indexOf("'Microsoft YaHei UI'"))
        .toBeLessThan(fontStack.indexOf("'Source Han Sans SC Local'"))
    }
  })

  it('compresses text assets and caches immutable build outputs', () => {
    expect(nginx).toContain('gzip on;')
    expect(nginx).toContain('gzip_types text/plain text/css application/javascript application/json')
    expect(nginx).toContain('location ~* ^/assets/.*\\.(?:js|css)$')
    expect(nginx).toContain('expires 1y;')
    expect(nginx).toContain('location = /index.html')
    expect(nginx).toContain('public, max-age=0, s-maxage=60, must-revalidate')
    expect(nginx).not.toContain('expires -1;')
    expect(caddy).toContain('header @spa_shell Cache-Control "public, max-age=0, s-maxage=60, must-revalidate"')
  })

  it('adds reverse-proxy limits before expensive cross exports and Jiuyou writes reach Node', () => {
    expect(nginx).toContain('zone=wendingtai_export:10m')
    expect(nginx).toContain('zone=wendingtai_cross_regions:10m')
    expect(nginx).toContain('zone=wendingtai_jiuyou_write:10m')
    expect(nginx).toContain('location ~ ^/local-data/cross/\\d+/union/[^/]+/export$')
    expect(nginx).toContain('location = /local-data/cross/regions')
    expect(nginx).toContain('location ~ ^/local-data/jiuyou/(?:predictions|discussions/(?:topics|replies))')
    expect(nginx).toContain('limit_req_status 429;')
  })

  it('suppresses duplicate application security headers at either reverse proxy', () => {
    for (const header of [
      'Strict-Transport-Security',
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Content-Security-Policy',
    ]) {
      expect(nginxProxy).toContain(`proxy_hide_header ${header};`)
      expect(caddy).toContain(`header_down -${header}`)
    }
  })

  it('discovers the correct hero artwork before React mounts', () => {
    expect(indexHtml).toContain('rel="preload"')
    expect(indexHtml).toContain('href="/media/hero-poster-desktop.webp"')
    expect(indexHtml).toContain('media="(min-width: 769px)"')
    expect(indexHtml).toContain('href="/media/hero-poster-mobile.webp"')
    expect(indexHtml).toContain('media="(max-width: 768px)"')
    expect(indexHtml).toContain('fetchpriority="high"')
  })

  it('emits Recharts into a deferred chart chunk', () => {
    expect(vite).toContain('manualChunks(id)')
    expect(vite).toContain("id.includes('node_modules/recharts')")
    expect(vite).toContain("return 'charts'")
  })
})
