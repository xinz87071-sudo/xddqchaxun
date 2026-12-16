import { describe, expect, it } from 'vitest'
import {
  EXTRA_ATTRIBUTES,
  EXTRA_ATTRIBUTE_GROUPS,
  extraAttributeMap,
  formatExtraAttributeValue,
} from './attributeCatalog'
import { buildLocalCrossAllianceMembers, buildLocalCrossGuildData } from './normalizers'
import { buildHistoryUnionBundle } from './exportManifest'
import type { LocalCrossTopOutput } from './types'

describe('extended member attribute catalog', () => {
  it('defines 48 unique extra attributes across all game groups', () => {
    expect(EXTRA_ATTRIBUTES).toHaveLength(48)
    expect(new Set(EXTRA_ATTRIBUTES.map((attr) => attr.key)).size).toBe(48)
    expect(EXTRA_ATTRIBUTES.map((attr) => attr.sourceLabel).join(',')).toContain('丹道抗性')
    for (const group of EXTRA_ATTRIBUTE_GROUPS) {
      expect(EXTRA_ATTRIBUTES.some((attr) => attr.group === group.id)).toBe(true)
    }
    expect(EXTRA_ATTRIBUTES.filter((attr) => attr.format === 'percent')).toHaveLength(30)
    expect(EXTRA_ATTRIBUTES.filter((attr) => attr.format === 'bigint')).toHaveLength(4)
  })

  it('keeps raw strings and formats percent values x10 without losing big integers', () => {
    const raw = {
      攻击: '58416263291927',
      闪避: '19050',
      抗暴击: '23161',
      护盾: '23',
      强化法相: '655',
      无双击破: '0',
      灵兽压制: '4843',
      丹道威压: '4788',
      灵压: '19000',
      增伤: '8604',
    }
    const map = extraAttributeMap(raw)
    expect(map).toMatchObject({
      attack: '58416263291927',
      dodge: '19050',
      resist_crit: '23161',
      shield: '23',
      faxiang_buff: '655',
      wushuang_break: '0',
      beast_suppress: '4843',
      dandao_pressure: '4788',
      spirit_pressure: '19000',
    })
    expect(map).not.toHaveProperty('damage_buff')
    expect(formatExtraAttributeValue(map?.attack, 'bigint')).toBe('58416263291927')
    expect(formatExtraAttributeValue(map?.dodge, 'percent')).toBe('1905%')
    expect(formatExtraAttributeValue(map?.shield, 'percent')).toBe('2.3%')
    expect(formatExtraAttributeValue(map?.beast_suppress, 'integer')).toBe('4843')
    expect(extraAttributeMap(map)).toEqual(map)
    expect(formatExtraAttributeValue('-7', 'percent')).toBe('-0.7%')
    expect(formatExtraAttributeValue('9007199254740993123456789', 'percent')).toBe('900719925474099312345678.9%')
    expect(formatExtraAttributeValue('0', 'percent')).toBe('0%')
    expect(formatExtraAttributeValue('not a number', 'integer')).toBe('—')
  })

  it('keeps DB values exact on the actual guild detail path without replacing core fields', () => {
    const union = { unionId: 'u1', union_name: '测试妖盟' }
    const extra = { 攻击: '9007199254740993123456789', dodge: 0, 反击: '21', 增伤: '555',
      护盾: {}, 敏捷: false, 生命: 9876543210987654000, 灵压: ' ', 隐藏: '33' }
    const detail = buildHistoryUnionBundle(union, [{
      player_id: '1', attrs_updated_at: '2026-12-16', damage_buff: '11', extra_attributes: JSON.stringify(extra),
    }])
    const guild = buildLocalCrossGuildData({ output: { unions: [detail!] } as LocalCrossTopOutput }, 'u1')
    expect(guild?.members[0].damage_buff).toBe(11)
    expect(guild?.members[0].extra_attributes).toEqual({ attack: extra.攻击, counter: '21', dodge: '0' })
    for (const raw of ['{', 'null', '[]', {}, { 攻击: ['1'] }, { 闪避: 'NaN' }]) {
      expect(extraAttributeMap(raw)).toBeUndefined()
    }
  })

  it('carries extra attributes into cross-alliance member rows', () => {
    const output = {
      createdAt: '2026-12-16T16:00:00+08:00',
      unions: [{
        union: { unionId: 'u1', union_name: '测试妖盟' },
        memberResults: [{
          ok: true,
          member: { playerId: 1001, serverId: 311212, name: '测试', realmsId: 2808 },
          selectedRaw: { 增伤: '8604', 攻击: '58416263291927', 闪避: '19050', 丹道抗性: '4944' },
        }],
      }],
    } as unknown as LocalCrossTopOutput
    const [member] = buildLocalCrossAllianceMembers(output, 'u1')
    expect(member.damageBuff).toBe(8604)
    expect(member.extraAttributes).toEqual({
      attack: '58416263291927',
      dodge: '19050',
      dandao_resist: '4944',
    })
  })
})
