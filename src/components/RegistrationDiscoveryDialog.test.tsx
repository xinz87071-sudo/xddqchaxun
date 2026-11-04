import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RegistrationDiscoveryDialog } from './RegistrationDiscoveryDialog'

const source = fs.readFileSync(fileURLToPath(new URL('./RegistrationDiscoveryDialog.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

const noop = () => undefined

describe('RegistrationDiscoveryDialog contexts', () => {
  it('shows concise home copy without exposing the internal collection workflow', () => {
    const html = renderToStaticMarkup(
      <RegistrationDiscoveryDialog context="home" onClose={noop} onRestart={noop} />,
    )

    expect(html).toContain('添加妖盟')
    expect(html).toContain('输入妖盟 ID 即可添加')
    expect(html).toContain('通常需要 1-3 分钟')
    expect(html).not.toContain('山头')
    expect(html).not.toContain('注册目录')
    expect(html).not.toContain('采集')
    expect(html).not.toContain('自动抓取')
    expect(source).toContain("context?: 'registration' | 'home'")
    expect(source).toContain("context = 'registration'")
    expect(source).toContain("context === 'home' ? '完成' : '继续注册'")
    expect(source).toContain('请稍候，添加完成后会显示结果。')
    expect(source).toContain("job.status === 'failed'\n                      ? job.message")
  })

  it('keeps the registration context and its completion action as the default', () => {
    const html = renderToStaticMarkup(
      <RegistrationDiscoveryDialog onClose={noop} onRestart={noop} />,
    )

    expect(html).toContain('添加未收录妖盟')
    expect(html).toContain('输入妖盟 ID 即可添加')
    expect(source).toContain("context === 'home' ? '添加妖盟' : '添加未收录妖盟'")
    expect(source).toContain("context === 'home' ? '完成' : '继续注册'")
    expect(source).toContain('请稍后返回注册页面查看')
  })
})
