import type { Alert, Counts, User } from './api'

export type HomeUser = Readonly<Pick<User, 'id' | 'username' | 'role'>> & {
  readonly permissions: Readonly<User['permissions']>
}
export type HomeServiceState = 'checking' | 'ready' | 'offline' | 'unknown'
export interface HomeAccessContext {
  readonly user: HomeUser | null
  readonly authenticated: boolean
  readonly service: HomeServiceState
  readonly revalidating?: boolean
}
export type ScreeningMode = 'images' | 'video' | 'camera'
export type HomeRouteId = 'home' | 'dashboard' | 'records' | 'alerts' | 'assistant'
  | 'administration' | 'audit' | 'screening' | 'flow' | 'screening-history' | 'office' | 'big-screen'
export type HomeRoute = Readonly<
  { id: 'screening'; mode: ScreeningMode }
  | { id: Exclude<HomeRouteId, 'screening'>; mode?: never }
>
export type HomeEntryState = 'available' | 'unsupported' | 'blocked' | 'forbidden' | 'unavailable' | 'unverified'
export type HomeRouteFailure = Readonly<{
  ok: false
  code: 'invalid-hash' | 'unknown-route' | 'invalid-query'
  message: string
}>
export type HomeRouteMatch = Readonly<{ ok: true; route: HomeRoute; hash: string }>
export type HomeRouteParse = HomeRouteMatch | HomeRouteFailure
export type HomeRouteResolution = HomeRouteFailure | Readonly<HomeRouteMatch & {
  state: HomeEntryState
  reason: string
}>
export interface HomeEntry {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly hash: string
  readonly route: HomeRoute
  readonly group: 'business' | 'existing' | 'management'
  readonly state: HomeEntryState
  readonly reason: string
}
export type HomeUnreadState = 'not_requested' | 'loading' | 'unknown'
  | 'unavailable' | 'forbidden' | 'unsupported'
export type HomeUnreadSummary = Readonly<{ state: HomeUnreadState; detail?: string }>
export type HomeValueSummary<T> = Readonly<{
  state: 'ready' | 'stale'
  value: T
  // Client account scope captured with the approved read, not a backend authorization claim.
  accountId: string
  receivedAt: number
  detail?: string
}>
export type HomeCountsSummary = HomeValueSummary<Readonly<Counts>> | HomeUnreadSummary
export type HomeRecentAlert = Readonly<Pick<Alert, 'id' | 'code' | 'label' | 'state' | 'created_at'>>
export type HomeRecentSummary = HomeValueSummary<readonly HomeRecentAlert[]>
  | Readonly<{ state: 'empty'; accountId: string; receivedAt: number; detail?: string }>
  | HomeUnreadSummary
