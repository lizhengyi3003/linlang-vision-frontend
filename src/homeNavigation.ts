export interface NavigationLocation {
  readonly hash: string
  readonly position: number | null
}
export interface NavigationContext {
  readonly authority: string
  readonly capture: number
  readonly active: boolean
  readonly homeAllowed: boolean
}
export interface NavigationIntent {
  readonly id: number
  readonly target: NavigationLocation
  readonly source: 'push' | 'traverse'
  readonly authority: string
  readonly capture: number
  readonly confirmStop: boolean
  readonly phase: 'restoring' | 'prompt' | 'stopping' | 'replaying' | 'queued'
}
interface Traversal {
  readonly target: NavigationLocation
  readonly kind: 'restore' | 'replay' | 'discard'
  readonly intentId: number
}
export interface NavigationState {
  readonly sequence: number
  readonly accepted: NavigationLocation
  readonly browser: NavigationLocation
  readonly pending: NavigationIntent | null
  readonly traversal: Traversal | null
  readonly notice: string
}
export type NavigationEffect =
  | Readonly<{ type: 'write'; mode: 'push' | 'replace'; location: NavigationLocation; restart: boolean }>
  | Readonly<{ type: 'go'; delta: number }>
  | Readonly<{ type: 'stop'; intentId: number }>
export interface NavigationTransition {
  readonly state: NavigationState
  readonly effects: readonly NavigationEffect[]
}
const same = (a: NavigationLocation, b: NavigationLocation) =>
  a.hash === b.hash && a.position === b.position
const result = (state: NavigationState, effects: readonly NavigationEffect[] = []): NavigationTransition =>
  ({ state, effects })
const fresh = (intent: NavigationIntent, context: NavigationContext) =>
  intent.authority === context.authority && intent.capture === context.capture
const homeAllowed = (intent: NavigationIntent, context: NavigationContext) =>
  intent.target.hash !== '#home' || context.homeAllowed

export function createHomeNavigation(hash: string): NavigationState {
  const location = { hash, position: 0 }
  return { sequence: 0, accepted: location, browser: location, pending: null, traversal: null, notice: '' }
}

// Restoring an unknown browser position deliberately starts a new local history chain.
function restore(state: NavigationState): NavigationTransition {
  if (same(state.browser, state.accepted)) return result(state)
  if (state.traversal) return result(state)
  const from = state.browser.position, to = state.accepted.position
  if (from !== null && to !== null && from !== to) {
    return result({
      ...state,
      pending: state.pending ? { ...state.pending, phase: 'restoring' } : null,
      traversal: { kind: 'restore', target: state.accepted, intentId: state.sequence },
    }, [{ type: 'go', delta: to - from }])
  }
  const location = { hash: state.accepted.hash, position: 0 }
  return result({
    ...state, accepted: location, browser: location,
    pending: state.pending ? { ...state.pending, target: { ...state.pending.target, position: null } } : null,
  }, [{ type: 'write', mode: 'replace', location, restart: true }])
}

function commit(state: NavigationState, intent: NavigationIntent): NavigationTransition {
  if (intent.source === 'push') {
    const restart = state.browser.position === null
    const location = { hash: intent.target.hash, position: restart ? 0 : state.browser.position! + 1 }
    return result({ ...state, accepted: location, browser: location, pending: null, traversal: null, notice: '' },
      [{ type: 'write', mode: 'push', location, restart }])
  }
  const from = state.browser.position, to = intent.target.position
  if (same(state.browser, intent.target) && to !== null) {
    return result({ ...state, accepted: intent.target, pending: null, traversal: null, notice: '' })
  }
  if (from !== null && to !== null && from !== to) {
    return result({
      ...state, pending: { ...intent, phase: 'replaying' },
      traversal: { kind: 'replay', target: intent.target, intentId: intent.id },
    }, [{ type: 'go', delta: to - from }])
  }
  const location = { hash: intent.target.hash, position: 0 }
  return result({ ...state, accepted: location, browser: location, pending: null, traversal: null, notice: '' },
    [{ type: 'write', mode: 'replace', location, restart: true }])
}

function resume(state: NavigationState, context: NavigationContext): NavigationTransition {
  const intent = state.pending
  if (!intent || state.traversal) return result(state)
  if (!fresh(intent, context) || (intent.confirmStop && !homeAllowed(intent, context))) {
    return invalidateHomeNavigation(state, '导航上下文已变化，请重新选择页面。')
  }
  if (!intent.confirmStop) return commit(state, intent)
  if (!same(state.browser, state.accepted) && state.browser.position !== null
    && state.accepted.position !== null && state.browser.position !== state.accepted.position) {
    return restore(state)
  }
  return result({ ...state, pending: { ...intent, phase: 'prompt' } })
}

export function requestHomeNavigation(
  state: NavigationState, target: NavigationLocation, source: 'push' | 'traverse', context: NavigationContext,
): NavigationTransition {
  if (source === 'traverse' && same(target, state.browser)
    && (state.pending || state.traversal || same(target, state.accepted))) return result(state)
  if (source === 'push' && target.hash === state.accepted.hash) return invalidateHomeNavigation(state)
  let next: NavigationState = source === 'traverse' ? { ...state, browser: target } : state
  const traversal = next.traversal
  if (source === 'traverse' && traversal && same(target, traversal.target)) {
    next = { ...next, traversal: null }
    if (traversal.kind === 'discard') {
      const restored = restore(next)
      if (!restored.state.traversal) {
        const continued = resume(restored.state, context)
        return result(continued.state, [...restored.effects, ...continued.effects])
      }
      return restored
    }
    if (traversal.kind === 'restore') return resume(next, context)
    const intent = next.pending
    if (intent?.id === traversal.intentId && intent.phase === 'replaying'
      && fresh(intent, context) && homeAllowed(intent, context) && (!intent.confirmStop || !context.active)) {
      return result({ ...next, accepted: target, pending: null, notice: '' })
    }
    return resume(next, context)
  }
  const sequence = next.sequence + 1
  const intent: NavigationIntent = {
    id: sequence, target, source, authority: context.authority, capture: context.capture,
    confirmStop: target.hash === '#home' && context.active,
    phase: next.traversal ? 'queued' : 'prompt',
  }
  next = { ...next, sequence, pending: intent, notice: '' }
  return next.traversal ? result(next) : resume(next, context)
}

export function confirmHomeNavigation(
  state: NavigationState, intentId: number, context: NavigationContext,
): NavigationTransition {
  const intent = state.pending
  if (!intent || intent.id !== intentId || intent.phase !== 'prompt') return result(state)
  if (!fresh(intent, context) || !homeAllowed(intent, context)) {
    return invalidateHomeNavigation(state, '导航确认已失效，请重新核验后操作。')
  }
  if (!context.active) return commit(state, intent)
  return result({ ...state, pending: { ...intent, phase: 'stopping' } }, [{ type: 'stop', intentId }])
}

export function completeHomeNavigationStop(
  state: NavigationState, intentId: number, context: NavigationContext,
): NavigationTransition {
  const intent = state.pending
  if (!intent || intent.id !== intentId || intent.phase !== 'stopping') return result(state)
  if (intent.authority !== context.authority || context.active || !homeAllowed(intent, context)) {
    return invalidateHomeNavigation(state, '采集或权限已变化，未提交首页导航。')
  }
  return commit(state, { ...intent, capture: context.capture })
}

export function cancelHomeNavigation(state: NavigationState, intentId: number): NavigationTransition {
  if (!state.pending || state.pending.id !== intentId || state.pending.phase !== 'prompt') return result(state)
  return restore({ ...state, sequence: state.sequence + 1, pending: null, notice: '' })
}

export function invalidateHomeNavigation(state: NavigationState, notice = ''): NavigationTransition {
  if (!state.pending && !state.traversal) return notice ? result({ ...state, notice }) : result(state)
  const traversal = state.traversal?.kind === 'replay'
    ? { ...state.traversal, kind: 'discard' as const } : state.traversal
  const next = { ...state, sequence: state.sequence + 1, pending: null, traversal, notice }
  return traversal ? result(next) : restore(next)
}

// A failed browser adapter never guesses another go() delta.
export function failHomeHistory(state: NavigationState, notice: string): NavigationTransition {
  const location = { hash: state.accepted.hash, position: 0 }
  return result({
    ...state, sequence: state.sequence + 1, accepted: location, browser: location,
    pending: null, traversal: null, notice,
  }, [{ type: 'write', mode: 'replace', location, restart: true }])
}
