/** Client display contract only. No screening endpoint or RBAC grant exists by
 * importing these types. Future adapters must validate snapshots and authorize
 * every command; these components neither run tasks nor send commands. */
export type ScreeningInputKind = 'images' | 'video' | 'network_camera'
export type ScreeningTaskState = 'created' | 'blocked' | 'queued' | 'running'
  | 'cancel_requested' | 'cancelled' | 'succeeded' | 'partial' | 'failed'
export interface ScreeningScope {
  readonly accountId: string
  readonly authEpoch: string
  readonly viewGeneration: string
}
export interface ScreeningContext {
  readonly accountId: string | null
  readonly authEpoch: string
  readonly viewGeneration: string
  readonly verified: boolean
  readonly permissions: readonly string[]
  readonly service: 'ready' | 'offline' | 'unknown'
}
export type ScreeningUnreadState = 'not_submitted' | 'loading' | 'unknown'
  | 'blocked' | 'unavailable' | 'forbidden'
export type ScreeningView<T> = Readonly<{
  state: 'ready' | 'stale'
  scope: ScreeningScope
  receivedAt: string | null
  value: T
}> | Readonly<{ state: ScreeningUnreadState; detail?: string }>
export interface ScreeningModelSnapshot {
  readonly state: 'unknown' | 'blocked' | 'frozen'
  readonly requestedTier?: string
  readonly releaseId?: string
  readonly weightsSha256?: string
  readonly architecture?: string
  readonly classes?: readonly Readonly<{ id: number; label: string }>[]
  readonly targetClassIds?: readonly number[]
  readonly licenseId?: string
  readonly licenseState?: 'unknown' | 'approved' | 'blocked'
  readonly capability?: 'unknown' | 'approved' | 'blocked'
  readonly reason?: string
}
export interface ScreeningTaskSnapshot {
  readonly id: string
  readonly revision: string
  readonly inputKind: ScreeningInputKind
  readonly state: ScreeningTaskState
  readonly operator: Readonly<{ id: string | null; displayName: string | null }>
  readonly model: ScreeningModelSnapshot
  readonly progress: Readonly<{
    coverage: 'none' | 'partial' | 'complete'
    evaluated: number | null
    planned: number | null
    rejected: number | null
    hitResults: number | null
    noHitResults: number | null
    boxes: number | null
    captures: number | null
  }>
  readonly cancel: Readonly<{
    state: 'none' | 'not_sent' | 'sent_unknown' | 'requested' | 'confirmed'
    resourcesReleased: boolean | null
  }>
  readonly detail?: string
}
export interface ScreeningDetection {
  readonly classId: number
  readonly score: number
  readonly coordinateSpace: 'oriented_original_pixels' | 'unknown'
  readonly xyxy: readonly [number, number, number, number]
}
export interface ScreeningResultSnapshot {
  readonly id: string
  readonly taskId: string
  readonly revision: string
  readonly ordinal: number
  readonly evaluation: 'evaluated' | 'not_evaluated' | 'unknown'
  readonly outcome: 'hit' | 'no_hit' | 'error' | 'unknown'
  readonly modelReleaseId: string | null
  readonly observedAt: string | null
  readonly frame: Readonly<{
    width: number; height: number; space: 'oriented_original_pixels' | 'unknown'
  }> | null
  readonly detections: readonly ScreeningDetection[]
  readonly capture: Readonly<{
    id: string | null
    state: 'available' | 'missing' | 'error' | 'not_created' | 'unknown'
  }>
  readonly detail?: string
}
export interface ScreeningResultPage {
  readonly task: ScreeningTaskSnapshot
  readonly results: readonly ScreeningResultSnapshot[]
  readonly total: number | null
  readonly hasMore: boolean
}
export interface ScreeningAction extends ScreeningScope {
  readonly action: 'request_cancel' | 'view_result'
  readonly taskId: string
  readonly taskRevision: string
  readonly resultId?: string
  readonly resultRevision?: string
}

export function hasScreeningPermission(context: ScreeningContext, permission: string): boolean {
  return context.verified === true && typeof context.accountId === 'string'
    && context.accountId.length > 0 && context.permissions.includes(permission)
}
export function matchesScreeningScope(context: ScreeningContext, scope: ScreeningScope): boolean {
  return context.verified === true && scope.accountId === context.accountId
    && scope.authEpoch === context.authEpoch && scope.viewGeneration === context.viewGeneration
}
export function screeningViewState<T>(context: ScreeningContext, view: ScreeningView<T>):
  ScreeningUnreadState | 'ready' | 'stale' {
  if (!context.verified || !context.accountId) return 'unknown'
  if (!hasScreeningPermission(context, 'screening.read')) return 'forbidden'
  if (view.state !== 'ready' && view.state !== 'stale') return view.state
  if (!matchesScreeningScope(context, view.scope)) return 'unknown'
  return context.service === 'ready' && view.state === 'ready' ? 'ready' : 'stale'
}
export function knownScreeningCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
export function fixedScreeningModel(model: ScreeningModelSnapshot): boolean {
  const classes = model.classes
  return model.state === 'frozen' && !!model.releaseId?.trim()
    && /^[a-f\d]{64}$/i.test(model.weightsSha256 ?? '')
    && model.capability === 'approved' && model.licenseState === 'approved'
    && !!model.licenseId?.trim() && Array.isArray(classes) && classes.length > 0
    && classes.every(item => knownScreeningCount(item.id) && !!item.label?.trim())
    && new Set(classes.map(item => item.id)).size === classes.length
    && Array.isArray(model.targetClassIds) && model.targetClassIds.length > 0
    && model.targetClassIds.every(id => classes.some(item => item.id === id))
}
export function screeningResultOutcome(result: ScreeningResultSnapshot, model: ScreeningModelSnapshot):
  'hit' | 'no_hit' | 'error' | 'not_evaluated' | 'unknown' {
  if (result.outcome === 'error') return 'error'
  if (result.evaluation === 'not_evaluated') return 'not_evaluated'
  if (result.evaluation !== 'evaluated' || !fixedScreeningModel(model)
    || result.modelReleaseId !== model.releaseId) return 'unknown'
  if (result.outcome === 'no_hit' && result.detections.length === 0) return 'no_hit'
  if (result.outcome === 'hit' && result.detections.length > 0
    && result.detections.every(item => model.targetClassIds?.includes(item.classId)
      && Number.isFinite(item.score) && item.score >= 0 && item.score <= 1)) return 'hit'
  return 'unknown'
}
export function validScreeningBox(result: ScreeningResultSnapshot, box: ScreeningDetection): boolean {
  const frame = result.frame
  if (!frame || frame.space !== 'oriented_original_pixels'
    || !knownScreeningCount(frame.width) || frame.width < 1
    || !knownScreeningCount(frame.height) || frame.height < 1
    || box.coordinateSpace !== frame.space || box.xyxy.length !== 4
    || !box.xyxy.every(Number.isFinite)) return false
  const [x1, y1, x2, y2] = box.xyxy
  return 0 <= x1 && x1 < x2 && x2 <= frame.width && 0 <= y1 && y1 < y2 && y2 <= frame.height
}
