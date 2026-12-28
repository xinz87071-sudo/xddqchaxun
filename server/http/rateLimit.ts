import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  InMemoryRateLimiter,
  requestIp,
  type SecurityConfig,
} from '../security.ts'

export interface RequestRateLimitPolicy {
  bucket: string
  limit: number
  windowMs: number
}

export const REQUEST_RATE_LIMITS = {
  login: { bucket: 'login', limit: 8, windowMs: 15 * 60_000 },
  miniLogin: { bucket: 'mini-login', limit: 8, windowMs: 15 * 60_000 },
  miniBinding: { bucket: 'mini-binding', limit: 20, windowMs: 10 * 60_000 },
  miniPointReward: { bucket: 'mini-point-reward', limit: 40, windowMs: 60_000 },
  miniDiscoveryRead: { bucket: 'mini-discovery-read', limit: 60, windowMs: 60_000 },
  register: { bucket: 'register', limit: 5, windowMs: 60 * 60_000 },
  memberVerify: { bucket: 'member-verify', limit: 30, windowMs: 10 * 60_000 },
  rankingRead: { bucket: 'ranking-read', limit: 120, windowMs: 60_000 },
  ownGuildTrendRead: { bucket: 'own-guild-trend-read', limit: 40, windowMs: 60_000 },
  alliancePlannerStart: { bucket: 'alliance-planner-start', limit: 10, windowMs: 60_000 },
  alliancePlannerReadiness: { bucket: 'alliance-planner-readiness', limit: 40, windowMs: 60_000 },
  alliancePlannerProgress: { bucket: 'alliance-planner-progress', limit: 90, windowMs: 60_000 },
  crossRegionsFull: { bucket: 'cross-regions-full', limit: 12, windowMs: 60_000 },
  crossMemberExport: { bucket: 'cross-member-export', limit: 4, windowMs: 10 * 60_000 },
  jiuyouPrediction: { bucket: 'jiuyou-prediction', limit: 15, windowMs: 10 * 60_000 },
  jiuyouDiscussionTopic: { bucket: 'jiuyou-discussion-topic', limit: 4, windowMs: 10 * 60_000 },
  jiuyouDiscussionLike: { bucket: 'jiuyou-discussion-like', limit: 30, windowMs: 10 * 60_000 },
  jiuyouDiscussionReply: { bucket: 'jiuyou-discussion-reply', limit: 12, windowMs: 10 * 60_000 },
  jiuyouDiscussionDelete: { bucket: 'jiuyou-discussion-delete', limit: 15, windowMs: 10 * 60_000 },
  jiuyouImport: { bucket: 'jiuyou-import', limit: 12, windowMs: 10 * 60_000 },
  jiuyouMatchExport: { bucket: 'jiuyou-match-export', limit: 12, windowMs: 10 * 60_000 },
  guixuCollect: { bucket: 'guixu-collect', limit: 8, windowMs: 10 * 60_000 },
  jiuyouAllGroups: { bucket: 'jiuyou-all-groups', limit: 8, windowMs: 10 * 60_000 },
  manualRatingBlockStart: { bucket: 'manual-rating-block-start', limit: 8, windowMs: 10 * 60_000 },
  guixuExport: { bucket: 'guixu-export', limit: 12, windowMs: 10 * 60_000 },
} as const satisfies Record<string, RequestRateLimitPolicy>

interface EnforceRequestRateLimitOptions {
  /** Set only by the server after browser-admin authentication, never request input. */
  authenticatedAdmin?: boolean
  request: IncomingMessage
  response: ServerResponse
  limiter: InMemoryRateLimiter
  policy: RequestRateLimitPolicy
  config: SecurityConfig
  sendJson: (response: ServerResponse, status: number, value: unknown) => void
  record: (event: 'rate_limited', detail: Record<string, unknown>) => void
}

export function enforceRequestRateLimit({
  authenticatedAdmin = false,
  request,
  response,
  limiter,
  policy,
  config,
  sendJson,
  record,
}: EnforceRequestRateLimitOptions) {
  if (authenticatedAdmin) return true
  const ip = requestIp(request, config)
  const result = limiter.check(`${policy.bucket}:${ip}`, policy.limit, policy.windowMs)
  response.setHeader('X-RateLimit-Remaining', String(result.remaining))
  if (result.allowed) return true
  response.setHeader('Retry-After', String(result.retryAfterSeconds))
  record('rate_limited', { bucket: policy.bucket, ip })
  sendJson(response, 429, { error: 'rate_limited', message: '请求过于频繁，请稍后再试' })
  return false
}
