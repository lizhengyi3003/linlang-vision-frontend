import type {
  HomeAccessContext, HomeEntry, HomeEntryState, HomeRoute, HomeRouteId,
  HomeRouteParse, HomeRouteResolution, ScreeningMode,
} from './homeTypes'

const routeIds = new Set<HomeRouteId>([
  'home', 'dashboard', 'records', 'alerts', 'assistant', 'administration', 'audit',
  'screening', 'flow', 'screening-history', 'office', 'big-screen',
])
const modes = new Set<ScreeningMode>(['images', 'video', 'camera'])
const permissions: Partial<Record<HomeRouteId, readonly string[]>> = {
  dashboard: ['camera.read'], records: ['subjects.read'], alerts: ['alerts.read'],
  assistant: ['agent.use'], administration: ['accounts.manage', 'roles.manage'], audit: ['audit.read'],
}
const planned: Partial<Record<HomeRouteId, Readonly<{ state: 'unsupported' | 'blocked'; reason: string }>>> = {
  flow: { state: 'blocked', reason: '匿名人流尚未接入；轨迹重入、丢轨及 10/30/60 分钟去重口径待确认。' },
  office: { state: 'unsupported', reason: '办通群聊与频道在线尚未接入；私有智能体对话不是群聊。' },
  'big-screen': { state: 'blocked', reason: '统一任务、消息、人流与在线摘要尚未接入，暂不提供大屏统计。' },
}

export function parseHomeHash(hash: string): HomeRouteParse {
  const fail = (code: 'invalid-hash' | 'unknown-route' | 'invalid-query', message: string): HomeRouteParse =>
    ({ ok: false, code, message })
  if (typeof hash !== 'string' || hash.length > 512) return fail('invalid-hash', '页面地址格式无效')
  if (hash === '' || hash === '#') return { ok: true, route: { id: 'home' }, hash: '#home' }
  if (!hash.startsWith('#') || /[\u0000-\u0020\u007f\\#]/.test(hash.slice(1))) {
    return fail('invalid-hash', '请使用规范的工作台 hash 地址')
  }
  const raw = hash.slice(1), separator = raw.indexOf('?')
  const id = separator < 0 ? raw : raw.slice(0, separator)
  if (!/^[a-z][a-z-]*$/.test(id) || !routeIds.has(id as HomeRouteId)) {
    return fail('unknown-route', '未找到该页面，请返回业务首页')
  }
  const query = separator < 0 ? null : raw.slice(separator + 1)
  if (id === 'screening-history' && query !== null) {
    if (!query || /%(?![a-f\d]{2})/i.test(query)) return fail('invalid-query', '任务详情参数无效')
    const parameters = new URLSearchParams(query)
    const task = parameters.get('task')
    if (parameters.size !== 1 || parameters.getAll('task').length !== 1
      || !task || !/^[a-z\d][a-z\d_-]{0,127}$/i.test(task)) return fail('invalid-query', '请提供有效的任务标识，不接受其他或重复参数')
    return { ok: true, route: { id: 'screening-history' }, hash: '#screening-history?task=' + encodeURIComponent(task) }
  }
  if (id !== 'screening') {
    if (query !== null) return fail('invalid-query', '该页面不接受查询参数')
    return { ok: true, route: { id: id as Exclude<HomeRouteId, 'screening'> }, hash: '#' + id }
  }
  if (query === null) return {
    ok: true, route: { id: 'screening', mode: 'images' }, hash: '#screening?mode=images',
  }
  if (!query || /%(?![a-f\d]{2})/i.test(query)) return fail('invalid-query', '筛查模式参数无效')
  const parameters = new URLSearchParams(query)
  const mode = parameters.get('mode')
  if (parameters.size !== 1 || parameters.getAll('mode').length !== 1
    || !mode || !modes.has(mode as ScreeningMode)) {
    return fail('invalid-query', '请选择 images、video 或 camera，不接受其他或重复参数')
  }
  return {
    ok: true, route: { id: 'screening', mode: mode as ScreeningMode }, hash: '#screening?mode=' + mode,
  }
}

function verified(context: HomeAccessContext): boolean {
  return !!context.user && context.authenticated === true && context.revalidating !== true
}
function hasAny(context: HomeAccessContext, keys: readonly string[]): boolean {
  const actual = context.user?.permissions
  return Array.isArray(actual) && keys.some(key => actual.includes(key))
}
function access(route: HomeRoute, context: HomeAccessContext): { state: HomeEntryState; reason: string } {
  if (!verified(context)) return { state: 'unverified', reason: '登录或会话权限尚未确认，请先完成核验。' }
  // The display shell is reachable; it grants no screening.read/run permission.
  // Its scoped components separately show forbidden/unavailable until real APIs exist.
  if (route.id === 'screening' || route.id === 'screening-history') {
    return { state: 'available', reason: '页面已接入；任务与历史服务尚未接入，不能开始筛查或读取真实历史。' }
  }
  const feature = planned[route.id]
  if (feature) return feature
  const required = permissions[route.id]
  if (required && !hasAny(context, required)) return { state: 'forbidden', reason: '当前账号没有访问该页面的权限。' }
  if (route.id !== 'home' && context.service !== 'ready') {
    return { state: 'unavailable', reason: '业务服务暂不可用或状态未确认，请稍后重新检测。' }
  }
  return { state: 'available', reason: '' }
}
export function resolveHomeRoute(hash: string, context: HomeAccessContext): HomeRouteResolution {
  const parsed = parseHomeHash(hash)
  return parsed.ok ? { ...parsed, ...access(parsed.route, context) } : parsed
}

const definitions: readonly Readonly<{
  id: string; hash: string; label: string; description: string; group: HomeEntry['group']
}>[] = [
  { id: 'screening-images', hash: '#screening?mode=images', label: '静态图片比对', description: '查看筛查进度与结果；批图任务服务尚未接入。', group: 'business' },
  { id: 'screening-video', hash: '#screening?mode=video', label: '视频文件比对', description: '查看筛查进度与结果；视频任务服务尚未接入。', group: 'business' },
  { id: 'screening-camera', hash: '#screening?mode=camera', label: '摄像头实时比对', description: '查看筛查进度与结果；网络来源任务服务尚未接入。', group: 'business' },
  { id: 'flow', hash: '#flow', label: '匿名人流统计', description: '与身份档案分开的轨迹及窗口人次。', group: 'business' },
  { id: 'screening-history', hash: '#screening-history', label: '筛查历史', description: '历史与详情展示；真实任务记录服务尚未接入。', group: 'business' },
  { id: 'office', hash: '#office', label: '缉私办通', description: '群聊消息与频道在线。', group: 'business' },
  { id: 'assistant', hash: '#assistant', label: '分析智能体', description: '现有账号私有辅助研判；由用户明确发送。', group: 'business' },
  { id: 'big-screen', hash: '#big-screen', label: '数智大屏', description: '统一指标与态势展示。', group: 'business' },
  { id: 'dashboard', hash: '#dashboard', label: '实时总览', description: '现有摄像头、识别与会话状态。', group: 'existing' },
  { id: 'records', hash: '#records', label: '识别档案', description: '保留身份及物体参考档案。', group: 'existing' },
  { id: 'alerts', hash: '#alerts', label: '告警复核', description: '现有候选告警和人工复核。', group: 'existing' },
  { id: 'administration', hash: '#administration', label: '账号管理', description: '仅开放当前账号获授的管理分区。', group: 'management' },
  { id: 'audit', hash: '#audit', label: '审计日志', description: '现有操作留痕，不是办通消息审计。', group: 'management' },
]

export function createHomeEntries(context: HomeAccessContext): readonly HomeEntry[] {
  if (!verified(context)) return []
  return definitions.flatMap(definition => {
    const decision = resolveHomeRoute(definition.hash, context)
    if (!decision.ok || decision.state === 'forbidden') return []
    const label = definition.id === 'administration' && !hasAny(context, ['accounts.manage'])
      ? '角色与权限' : definition.label
    return [Object.freeze({
      ...definition, label, hash: decision.hash, route: Object.freeze({ ...decision.route }),
      state: decision.state, reason: decision.reason,
    })]
  })
}
