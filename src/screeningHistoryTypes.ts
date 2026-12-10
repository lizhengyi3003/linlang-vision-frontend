/** Proposed client display shapes only: not a backend DTO, endpoint or RBAC grant.
 * Read scope belongs to the viewing account; historical operator snapshots can
 * belong to other accounts. Server authorization must still precede projection. */
import { fixedScreeningModel, knownScreeningCount, screeningResultOutcome,
  screeningViewState } from './screeningTypes'
import type { ScreeningContext, ScreeningScope, ScreeningTaskSnapshot,
  ScreeningResultSnapshot, ScreeningView } from './screeningTypes'

export interface ScreeningHistoryQuery {
  readonly filterKey: string
  readonly cursor: string | null
}
export interface ScreeningHistorySnapshot extends ScreeningHistoryQuery {
  readonly id: string
  readonly sequence: string
  readonly consistent: boolean
}
export interface ScreeningHistoryRow {
  readonly task: ScreeningTaskSnapshot
  readonly createdAt: string | null
  readonly endedAt: string | null
  readonly sourceDisplay: string | null
}
export interface ScreeningHistoryPage {
  readonly snapshot: ScreeningHistorySnapshot
  readonly filterDisplay: string
  readonly items: readonly ScreeningHistoryRow[]
  readonly total: number | null
  readonly hasMore: boolean | null
  readonly nextCursor: string | null
}
export interface ScreeningInputHistory {
  readonly id: string
  readonly ordinal: number
  readonly displayName: string | null
  readonly validation: 'accepted' | 'rejected' | 'unknown'
  readonly evaluation: 'evaluated' | 'not_evaluated' | 'error' | 'unknown'
  readonly committedResultIds: readonly string[]
  readonly detail?: string
}
export interface ScreeningTaskDetail extends ScreeningHistoryRow {
  readonly snapshot: ScreeningHistorySnapshot
  readonly inputs: readonly ScreeningInputHistory[]
  readonly results: readonly ScreeningResultSnapshot[]
  readonly resultsTotal: number | null
  readonly resultsHaveMore: boolean
}
export interface ScreeningTaskDetailQuery extends ScreeningHistoryQuery {
  readonly taskId: string
}
export interface ScreeningHistoryIntent extends ScreeningScope {
  readonly action: 'next_page' | 'view_task' | 'view_result'
  readonly snapshotId: string
  readonly snapshotSequence: string
  readonly filterKey: string
  readonly cursor: string | null
  readonly nextCursor?: string
  readonly taskId?: string
  readonly taskRevision?: string
  readonly resultId?: string
  readonly resultRevision?: string
}
export const historyTaskLabels: Readonly<Record<ScreeningTaskSnapshot['state'], string>> = {
  created: '已接受任务', queued: '已确认排队', running: '运行中', blocked: '执行受阻，未执行',
  cancel_requested: '取消已请求，停止待确认', cancelled: '停止待确认',
  succeeded: '计划已完成', partial: '部分完成', failed: '执行失败',
}
export function historyTaskStatus(task: ScreeningTaskSnapshot): string {
  return task.state === 'cancelled' && task.cancel.state === 'confirmed'
    && task.cancel.resourcesReleased === true ? '已取消，资源释放已确认' : historyTaskLabels[task.state]
}
export function historyTaskAssessment(task: ScreeningTaskSnapshot): string {
  const progress = task.progress
  if (task.state === 'blocked' || progress.coverage === 'none'
    || !knownScreeningCount(progress.evaluated) || progress.evaluated === 0) return '尚无已确认评估，不判断未命中'
  if (!fixedScreeningModel(task.model)) return '评估快照存在，目标判定尚未核验'
  if (task.state === 'succeeded' && progress.coverage === 'complete'
    && progress.hitResults === 0 && progress.noHitResults === progress.evaluated) return '完整计划已评估，确认未命中'
  if (knownScreeningCount(progress.hitResults) && progress.hitResults > 0) return '已评估部分有命中；不外推未评估部分'
  return '仅有已评估子集；整体命中情况未确认'
}
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
export function validHistorySnapshot(snapshot: ScreeningHistorySnapshot, query: ScreeningHistoryQuery): boolean {
  return snapshot.consistent === true && nonempty(snapshot.id) && nonempty(snapshot.sequence)
    && /^(0|[1-9]\d*)$/.test(snapshot.sequence) && nonempty(query.filterKey)
    && snapshot.filterKey === query.filterKey && snapshot.cursor === query.cursor
    && (query.cursor === null || nonempty(query.cursor))
}
export function historyViewState<T extends { readonly snapshot: ScreeningHistorySnapshot }>(
  context: ScreeningContext, view: ScreeningView<T>, query: ScreeningHistoryQuery,
): ReturnType<typeof screeningViewState<T>> {
  const state = screeningViewState(context, view)
  if (!['ready', 'stale'].includes(state)) return state
  if (!nonempty(context.authEpoch) || !nonempty(context.viewGeneration)
    || (view.state !== 'ready' && view.state !== 'stale') || !validHistorySnapshot(view.value.snapshot, query)) return 'unknown'
  return state
}
export function makeHistoryIntent(scope: ScreeningScope, snapshot: ScreeningHistorySnapshot,
  action: ScreeningHistoryIntent['action']): ScreeningHistoryIntent {
  return { accountId: scope.accountId, authEpoch: scope.authEpoch, viewGeneration: scope.viewGeneration,
    action, snapshotId: snapshot.id, snapshotSequence: snapshot.sequence,
    filterKey: snapshot.filterKey, cursor: snapshot.cursor }
}
export function matchesHistoryIntent(context: ScreeningContext, snapshot: ScreeningHistorySnapshot,
  intent: ScreeningHistoryIntent): boolean {
  return context.accountId === intent.accountId && context.authEpoch === intent.authEpoch
    && context.viewGeneration === intent.viewGeneration && snapshot.id === intent.snapshotId
    && snapshot.sequence === intent.snapshotSequence && snapshot.filterKey === intent.filterKey
    && snapshot.cursor === intent.cursor
}
export function inputHistoryStatus(input: ScreeningInputHistory, detail: ScreeningTaskDetail): string {
  if (input.validation === 'rejected') return '输入校验失败，未评估'
  if (input.validation !== 'accepted') return '输入校验状态未知'
  if (input.evaluation === 'not_evaluated') return '未评估，不判断未命中'
  if (input.evaluation === 'error') return '评估失败，保留失败记录'
  if (input.evaluation !== 'evaluated' || input.committedResultIds.length === 0) return '评估状态待核验'
  const committed = input.committedResultIds.map(id => detail.results.find(result => result.id === id && result.taskId === detail.task.id))
  if (committed.some(result => !result)) return '已提交结果未全部包含于此快照，判定待核验'
  const outcomes = committed.map(result => screeningResultOutcome(result!, detail.task.model))
  if (outcomes.every(outcome => outcome === 'no_hit')) return '已评估，已提交结果未命中'
  if (outcomes.some(outcome => outcome === 'hit')) return '已评估，已提交结果有命中'
  return '已提交评估记录，目标判定待核验'
}
