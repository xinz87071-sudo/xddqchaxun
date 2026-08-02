import { createHmac, timingSafeEqual } from 'node:crypto'

const PREFIX = 'member_'

export function createMemberPublicId(
  secret: string,
  regionId: number,
  unionId: string | number,
  playerId: string | number,
) {
  const digest = createHmac('sha256', secret)
    .update(`${regionId}:${String(unionId).trim()}:${String(playerId).trim()}`)
    .digest('base64url')
  return `${PREFIX}${digest.slice(0, 32)}`
}

export function isMemberPublicId(value: unknown) {
  return typeof value === 'string' && /^member_[A-Za-z0-9_-]{32}$/.test(value)
}

export function memberPublicIdMatches(
  secret: string,
  publicId: string,
  regionId: number,
  unionId: string | number,
  playerId: string | number,
) {
  if (!isMemberPublicId(publicId)) return false
  const expected = Buffer.from(createMemberPublicId(secret, regionId, unionId, playerId))
  const actual = Buffer.from(publicId)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
