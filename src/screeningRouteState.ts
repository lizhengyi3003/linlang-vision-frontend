import type { HomeAccessContext } from './homeTypes'
import type { ScreeningContext, ScreeningResultPage, ScreeningTaskSnapshot, ScreeningView } from './screeningTypes'
import type { ScreeningHistoryPage, ScreeningHistoryQuery, ScreeningTaskDetail, ScreeningTaskDetailQuery } from './screeningHistoryTypes'
import { parseHomeHash } from './homeRoutes'

/** Display-only route adapter. There is deliberately no task/history transport,
 * capability-ready flag, task seed or cached private projection in this module. */
export interface ScreeningRouteState {
  readonly key: string
  readonly hash: string
  readonly mode: 'images' | 'video' | 'camera'
  readonly detailId: string | null
  readonly context: ScreeningContext
  readonly progress: ScreeningView<ScreeningTaskSnapshot>
  readonly results: ScreeningView<ScreeningResultPage>
  readonly history: ScreeningView<ScreeningHistoryPage>
  readonly detail: ScreeningView<ScreeningTaskDetail>
  readonly historyQuery: ScreeningHistoryQuery
  readonly detailQuery: ScreeningTaskDetailQuery
}
export interface ScreeningRouteIntent {
  readonly key: string
  readonly target: string
}
export function createScreeningRouteState(access: HomeAccessContext, hash: string,
  authority: string, generation: string): ScreeningRouteState {
  const parsed = parseHomeHash(hash)
  const acceptedHash = parsed.ok ? parsed.hash : hash
  const verified = !!access.user && access.authenticated && !access.revalidating
  const context: ScreeningContext = Object.freeze({
    accountId: access.user?.id ?? null, authEpoch: authority, viewGeneration: generation,
    verified, permissions: Object.freeze([...(access.user?.permissions ?? [])]),
    service: access.service === 'ready' ? 'ready' : access.service === 'offline' ? 'offline' : 'unknown',
  })
  const state = access.revalidating || access.service === 'checking' ? 'loading'
    : !verified ? 'unknown'
      : !context.permissions.includes('screening.read') ? 'forbidden'
        : access.service === 'unknown' ? 'unknown' : 'unavailable'
  const unavailable = Object.freeze({ state, detail: '筛查任务与历史服务尚未接入，不能开始任务或读取历史。' })
  const detailId = parsed.ok && parsed.route.id === 'screening-history'
    ? new URLSearchParams(parsed.hash.split('?')[1] ?? '').get('task') : null
  const historyQuery = Object.freeze({ filterKey: 'screening-history', cursor: null })
  return Object.freeze({
    key: JSON.stringify([context.accountId, authority, generation, context.verified, context.permissions, access.service, acceptedHash]),
    hash: acceptedHash, context, mode: parsed.ok && parsed.route.id === 'screening' ? parsed.route.mode : 'images', detailId,
    progress: unavailable, results: unavailable, history: unavailable, detail: unavailable,
    historyQuery, detailQuery: Object.freeze({ ...historyQuery, taskId: detailId ?? '' }),
  })
}
/** Only page selection is actionable. This never authorizes a business command. */
export function screeningNavigationTarget(current: ScreeningRouteState, intent: ScreeningRouteIntent): string | null {
  if (!current.context.verified || current.key !== intent.key) return null
  const parsed = parseHomeHash(intent.target)
  if (!parsed.ok || (parsed.route.id !== 'screening' && parsed.route.id !== 'screening-history')) return null
  return parsed.hash
}
