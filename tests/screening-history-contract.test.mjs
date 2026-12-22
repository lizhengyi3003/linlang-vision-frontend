import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { renderToString } from '@vue/server-renderer'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const vueURL = pathToFileURL(require.resolve('vue')).href
const imports = new Map([['vue', vueURL]])
let serial = 0
function moduleURL(source) {
  let code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
  }).outputText
  code = code.replace(/from\s*['"]([^'"]+)['"]/g, (_match, name) => {
    assert.ok(imports.has(name), 'unmapped runtime import: ' + name)
    return 'from ' + JSON.stringify(imports.get(name))
  })
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial
}
imports.set('./screeningTypes', moduleURL(readFileSync(resolve(root, 'src/screeningTypes.ts'), 'utf8')))
imports.set('./screeningHistoryTypes', moduleURL(readFileSync(resolve(root, 'src/screeningHistoryTypes.ts'), 'utf8')))
async function loadComponent(name) {
  const filename = resolve(root, 'src', name)
  const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'history-test-' + ++serial, inlineTemplate: true,
    fs: { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') } })
  const url = moduleURL(script.content)
  imports.set('./' + name, url)
  return (await import(url)).default
}
await loadComponent('ScreeningResults.vue') // Actual frozen parent dependency, no stubbing its guards.
const History = await loadComponent('ScreeningHistory.vue')
const Detail = await loadComponent('TaskDetail.vue')
const context = (overrides = {}) => ({ accountId: 'viewer-A', authEpoch: 'auth-1', viewGeneration: 'view-1',
  verified: true, permissions: ['screening.read'], service: 'ready', ...overrides })
const scope = (overrides = {}) => ({ accountId: 'viewer-A', authEpoch: 'auth-1', viewGeneration: 'view-1', ...overrides })
const query = (overrides = {}) => ({ filterKey: 'filters-A', cursor: null, ...overrides })
const snapshot = (overrides = {}) => ({ id: 'snapshot-A', sequence: '9007199254740993123', consistent: true, ...query(), ...overrides })
const model = (overrides = {}) => ({ state: 'frozen', releaseId: 'fixture-historical-v1', weightsSha256: 'b'.repeat(64),
  architecture: 'fixture-only', requestedTier: 'not-decided', classes: [{ id: 5, label: '合成目标' }], targetClassIds: [5],
  licenseId: 'fixture-license', licenseState: 'approved', capability: 'approved', ...overrides })
const task = (overrides = {}) => ({ id: 'task-A', revision: '8', inputKind: 'images', state: 'partial',
  operator: { id: 'operator-other', displayName: '虚构其他操作者' }, model: model(),
  progress: { coverage: 'partial', evaluated: 1, planned: 3, rejected: 1, hitResults: 1, noHitResults: 0, boxes: 1, captures: 0 },
  cancel: { state: 'none', resourcesReleased: null }, ...overrides })
const row = (overrides = {}) => ({ task: task(), createdAt: '2026-12-07T02:00:00Z', endedAt: null,
  sourceDisplay: '合成批图来源', ...overrides })
const page = (overrides = {}) => ({ snapshot: snapshot(), filterDisplay: '合成筛选显示', items: [row()], total: null,
  hasMore: true, nextCursor: 'opaque:page-B/==?x', ...overrides })
const result = (overrides = {}) => ({ id: 'result-A', taskId: 'task-A', revision: '3', ordinal: 1,
  evaluation: 'evaluated', outcome: 'hit', modelReleaseId: 'fixture-historical-v1', observedAt: '2026-12-07T02:00:01Z',
  frame: { width: 320, height: 240, space: 'oriented_original_pixels' },
  detections: [{ classId: 5, score: 0.8, coordinateSpace: 'oriented_original_pixels', xyxy: [1, 2, 30, 40] }],
  capture: { id: 'capture-A', state: 'missing' }, ...overrides })
const input = (overrides = {}) => ({ id: 'input-A', ordinal: 1, displayName: '虚构图片.jpg', validation: 'accepted',
  evaluation: 'evaluated', committedResultIds: ['result-A'], ...overrides })
const detail = (overrides = {}) => ({ ...row(), snapshot: snapshot(), inputs: [input()], results: [result()],
  resultsTotal: 1, resultsHaveMore: false, ...overrides })
const ready = (value, overrides = {}) => ({ state: 'ready', scope: scope(), receivedAt: '2026-12-07T02:00:02Z', value, ...overrides })
const detailQuery = (overrides = {}) => ({ ...query(), taskId: 'task-A', ...overrides })
const renderer = Vue.createRenderer({
  createElement: type => ({ type, props: {}, children: [], parent: null }),
  createText: text => ({ text, children: [] }), createComment: comment => ({ comment, children: [] }),
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node)
    const index = anchor ? parent.children.indexOf(anchor) : -1
    node.parent = parent
    if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node)
  },
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); node.parent = null },
  setText(node, text) { node.text = text }, setElementText(node, text) { node.text = text; node.children = [] },
  patchProp(node, key, _old, value) { node.props[key] = value }, parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
})
function mount(comp, initial) {
  const props = Vue.reactive({ ...initial }), tree = { children: [] }
  const app = renderer.createApp({ render: () => Vue.h(comp, props) })
  app.mount(tree)
  return { tree, unmount: () => app.unmount(), async update(value) { Object.assign(props, value); await Vue.nextTick() } }
}
function nodes(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...(node.children ?? []).flatMap(child => nodes(child, predicate))]
}
const text = node => String(node.text ?? '') + (node.children ?? []).map(text).join('')
function button(tree, label) {
  const item = nodes(tree, node => node.type === 'button' && text(node) === label)[0]
  assert.ok(item, 'button not found: ' + label)
  return item
}
const click = node => [node.props.onClick].flat().forEach(fn => fn?.({}))
const historyRows = tree => nodes(tree, node => node.props?.['data-history-task']).map(node => node.props['data-history-task'])
const totals = tree => nodes(tree, node => Object.hasOwn(node.props ?? {}, 'data-history-total')).map(text)
const state = (tree, prop) => nodes(tree, node => node.props?.[prop])[0]?.props[prop]
const intentBase = () => ({ ...scope(), snapshotId: 'snapshot-A', snapshotSequence: '9007199254740993123', filterKey: 'filters-A', cursor: null })

test('authorized shared history includes other operators instead of enforcing owner-only visibility', () => {
  const value = mount(History, { context: context(), query: query(), view: ready(page()) })
  try {
    assert.deepEqual(historyRows(value.tree), ['task-A']); assert.match(text(value.tree), /虚构其他操作者/)
    assert.match(text(value.tree), /operator-other/); assert.match(text(value.tree), /系统共享历史/)
  } finally { value.unmount() }
})

test('ready empty history is distinct from unknown and explicit zero total is never inferred from page length', async () => {
  const value = mount(History, { context: context(), query: query(), view: ready(page({ items: [], total: 0, hasMore: false, nextCursor: null })) })
  try {
    assert.match(text(value.tree), /本次成功分页暂无任务/); assert.deepEqual(totals(value.tree), ['该筛选已确认总量：0'])
    await value.update({ view: ready(page({ items: [], total: null })) })
    assert.match(text(value.tree), /本次成功分页暂无任务/); assert.deepEqual(totals(value.tree), []); assert.match(text(value.tree), /总量未知/)
    await value.update({ view: { state: 'unknown' } })
    assert.doesNotMatch(text(value.tree), /本次成功分页暂无任务/); assert.equal(state(value.tree, 'data-history-state'), 'unknown')
  } finally { value.unmount() }
})

test('explicit snapshot total survives pagination; unknown and contradictory totals are not replaced by row count', () => {
  for (const total of [null, NaN, -1, 0]) {
    const value = mount(History, { context: context(), query: query(), view: ready(page({ total })) })
    try { assert.deepEqual(totals(value.tree), []); assert.deepEqual(historyRows(value.tree), ['task-A']) } finally { value.unmount() }
  }
  const value = mount(History, { context: context(), query: query(), view: ready(page({ total: 42 })) })
  try { assert.deepEqual(totals(value.tree), ['该筛选已确认总量：42']) } finally { value.unmount() }
})

test('unknown/unconfirmed snapshot id, sequence, filters or cursor hides private rows and disables intents', () => {
  for (const changes of [{ consistent: false }, { id: '' }, { sequence: '' }, { sequence: '1.5' }, { sequence: '01' },
    { filterKey: 'another-filter' }, { cursor: 'other-page' }]) {
    const value = mount(History, { context: context(), query: query(), view: ready(page({ snapshot: snapshot(changes) })) })
    try { assert.equal(state(value.tree, 'data-history-state'), 'unknown'); assert.deepEqual(historyRows(value.tree), []); assert.deepEqual(totals(value.tree), []) }
    finally { value.unmount() }
  }
})

test('unverified session, unknown epoch/generation, wrong read scope and missing permission never leak private projections', () => {
  for (const [ctx, projection] of [[context({ verified: false }), ready(page())], [context({ authEpoch: '' }), ready(page(), { scope: scope({ authEpoch: '' }) })],
    [context({ viewGeneration: '' }), ready(page(), { scope: scope({ viewGeneration: '' }) })], [context(), ready(page(), { scope: scope({ accountId: 'other-viewer' }) })],
    [context({ permissions: [], role: '管理员' }), ready(page())]]) {
    const value = mount(History, { context: ctx, query: query(), view: projection })
    try { assert.doesNotMatch(text(value.tree), /task-A|operator-other|fixture-historical-v1/); assert.deepEqual(totals(value.tree), []) }
    finally { value.unmount() }
  }
})

test('offline cached empty, offline with no cache, stale and forbidden have truthful different displays', () => {
  const fixtures = [
    [{ context: context({ service: 'offline' }), view: ready(page({ items: [], total: 0 })) }, 'stale', /上次成功分页为空，当前是否为空未知/],
    [{ context: context({ service: 'offline' }), view: { state: 'unavailable' } }, 'unavailable', /服务暂不可用/],
    [{ context: context(), view: ready(page(), { state: 'stale' }) }, 'stale', /上次成功快照已过期/],
    [{ context: context({ permissions: [] }), view: ready(page()) }, 'forbidden', /无筛查历史读取权限/],
  ]
  for (const [props, expected, phrase] of fixtures) {
    const value = mount(History, { query: query(), ...props })
    try { assert.equal(state(value.tree, 'data-history-state'), expected); assert.match(text(value.tree), phrase); assert.deepEqual(totals(value.tree), []) }
    finally { value.unmount() }
  }
})

test('next page and task detail emit captured opaque cursor, exact decimal sequence and stable identity only on clicks', () => {
  const next = [], details = []
  const value = mount(History, { context: context(), query: query(), view: ready(page()), onNextPage: event => next.push(event), onViewTask: event => details.push(event) })
  try {
    assert.deepEqual(next, []); assert.deepEqual(details, [])
    click(button(value.tree, '查看下一页')); click(button(value.tree, '查看任务详情'))
    assert.deepEqual(next, [{ ...intentBase(), action: 'next_page', nextCursor: 'opaque:page-B/==?x' }])
    assert.deepEqual(details, [{ ...intentBase(), action: 'view_task', taskId: 'task-A', taskRevision: '8' }])
  } finally { value.unmount() }
})

test('next-page intent cannot be emitted for missing, repeated or unconfirmed next cursor', () => {
  for (const changes of [{ nextCursor: null }, { nextCursor: ' ' }, { hasMore: null }, { hasMore: false }]) {
    const events = [], value = mount(History, { context: context(), query: query(), view: ready(page(changes)), onNextPage: event => events.push(event) })
    try { click(button(value.tree, '查看下一页')); assert.deepEqual(events, []); assert.equal(button(value.tree, '查看下一页').props.disabled, true) }
    finally { value.unmount() }
  }
  const events = [], value = mount(History, { context: context(), query: query({ cursor: 'same' }),
    view: ready(page({ snapshot: snapshot({ cursor: 'same' }), nextCursor: 'same' })), onNextPage: event => events.push(event) })
  try { click(button(value.tree, '查看下一页')); assert.deepEqual(events, []) } finally { value.unmount() }
})

test('retained old page and row handlers cannot act on a new snapshot even when task and cursor happen to match', async () => {
  const next = [], details = [], value = mount(History, { context: context(), query: query(), view: ready(page()),
    onNextPage: event => next.push(event), onViewTask: event => details.push(event) })
  try {
    const oldNext = button(value.tree, '查看下一页'), oldDetail = button(value.tree, '查看任务详情')
    await value.update({ view: ready(page({ snapshot: snapshot({ id: 'snapshot-B', sequence: '9007199254740993124' }) })) })
    click(oldNext); click(oldDetail); assert.deepEqual(next, []); assert.deepEqual(details, [])
    click(button(value.tree, '查看下一页')); assert.equal(next[0].snapshotId, 'snapshot-B')
    click(button(value.tree, '查看任务详情')); assert.equal(details[0].snapshotSequence, '9007199254740993124')
  } finally { value.unmount() }
})

test('filter or page change before new response hides the old page; old clicks never target the next view', async () => {
  for (const update of [query({ filterKey: 'filters-B' }), query({ cursor: 'opaque-B' })]) {
    const events = [], value = mount(History, { context: context(), query: query(), view: ready(page()),
      onNextPage: event => events.push(event), onViewTask: event => events.push(event) })
    try {
      const oldNext = button(value.tree, '查看下一页'), oldDetail = button(value.tree, '查看任务详情')
      await value.update({ query: update }); click(oldNext); click(oldDetail)
      assert.equal(state(value.tree, 'data-history-state'), 'unknown'); assert.deepEqual(historyRows(value.tree), []); assert.deepEqual(events, [])
    } finally { value.unmount() }
  }
})

test('changed task revision, account, auth epoch, view generation or revoked read rejects retained history callbacks', async () => {
  const changes = [{ view: ready(page({ items: [row({ task: task({ revision: '9' }) })] })) },
    { context: context({ accountId: 'viewer-B' }) }, { context: context({ authEpoch: 'auth-2' }) },
    { context: context({ viewGeneration: 'view-2' }) }, { context: context({ permissions: [] }) },
    { context: context({ service: 'offline' }) }]
  for (const change of changes) {
    const events = [], value = mount(History, { context: context(), query: query(), view: ready(page()), onViewTask: event => events.push(event) })
    try {
      const old = button(value.tree, '查看任务详情'); await value.update(change); click(old); assert.deepEqual(events, [])
      if (change.context && change.context.service !== 'offline') assert.deepEqual(historyRows(value.tree), [])
    } finally { value.unmount() }
  }
})

test('unmounted history next and detail handlers have no effects', () => {
  const events = [], value = mount(History, { context: context(), query: query(), view: ready(page()),
    onNextPage: event => events.push(event), onViewTask: event => events.push(event) })
  const oldNext = button(value.tree, '查看下一页'), oldDetail = button(value.tree, '查看任务详情')
  value.unmount(); click(oldNext); click(oldDetail); assert.deepEqual(events, [])
})

test('history preserves complete no-hit, partial, failed, blocked and confirmed cancelled records', () => {
  const completed = task({ id: 'no-hit', state: 'succeeded', progress: { ...task().progress, coverage: 'complete', evaluated: 2, hitResults: 0, noHitResults: 2 } })
  const value = mount(History, { context: context(), query: query(), view: ready(page({ items: [
    row({ task: completed }), row({ task: task({ id: 'partial' }) }), row({ task: task({ id: 'failed', state: 'failed' }) }),
    row({ task: task({ id: 'blocked', state: 'blocked', model: model({ state: 'unknown' }) }) }),
    row({ task: task({ id: 'cancelled', state: 'cancelled', cancel: { state: 'confirmed', resourcesReleased: true } }) }),
  ] })) })
  try {
    assert.deepEqual(historyRows(value.tree), ['no-hit', 'partial', 'failed', 'blocked', 'cancelled'])
    assert.match(text(value.tree), /完整计划已评估，确认未命中/); assert.match(text(value.tree), /部分完成/)
    assert.match(text(value.tree), /执行失败/); assert.match(text(value.tree), /执行受阻，未执行/); assert.match(text(value.tree), /资源释放已确认/)
  } finally { value.unmount() }
})

test('details preserve other-operator, frozen model and source snapshots without a current model/source read', () => {
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()) })
  try {
    assert.match(text(value.tree), /虚构其他操作者/); assert.match(text(value.tree), /fixture-historical-v1/)
    assert.match(text(value.tree), new RegExp('b'.repeat(64))); assert.match(text(value.tree), /fixture-license/)
    assert.match(text(value.tree), /5: 合成目标/); assert.match(text(value.tree), /当前模型或来源不可读时不重算/)
    assert.doesNotMatch(text(value.tree), /当前模型已就绪/)
  } finally { value.unmount() }
})

test('each input keeps evaluated, rejected, not evaluated, failed and missing committed result states separate', () => {
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail({ inputs: [
    input(), input({ id: 'rejected', validation: 'rejected', evaluation: 'not_evaluated', committedResultIds: [], detail: '虚构校验失败' }),
    input({ id: 'waiting', evaluation: 'not_evaluated', committedResultIds: [] }),
    input({ id: 'error', evaluation: 'error', committedResultIds: [] }),
    input({ id: 'not-on-page', committedResultIds: ['not-loaded-result'] }),
  ] })) })
  try {
    assert.match(text(value.tree), /已评估，已提交结果有命中/); assert.match(text(value.tree), /输入校验失败，未评估/)
    assert.match(text(value.tree), /未评估，不判断未命中/); assert.match(text(value.tree), /评估失败，保留失败记录/)
    assert.match(text(value.tree), /未全部包含于此快照/); assert.match(text(value.tree), /虚构校验失败/)
  } finally { value.unmount() }
})

test('a completed evaluated no-hit input is visible while an unknown model cannot convert it to verified no-hit', async () => {
  const outcome = result({ outcome: 'no_hit', detections: [], capture: { id: null, state: 'not_created' } })
  const completed = task({ state: 'succeeded', progress: { ...task().progress, coverage: 'complete', evaluated: 1, hitResults: 0, noHitResults: 1 } })
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail({ task: completed, results: [outcome] })) })
  try {
    assert.match(text(value.tree), /已评估，已提交结果未命中/)
    await value.update({ view: ready(detail({ task: task({ model: model({ state: 'unknown', capability: 'unknown', releaseId: undefined }) }), results: [outcome] })) })
    assert.doesNotMatch(text(value.tree), /已评估，已提交结果未命中|完整计划已评估，确认未命中/)
    assert.match(text(value.tree), /目标判定待核验/)
  } finally { value.unmount() }
})

test('missing/failed capture preserves hit metadata without loading a URL, borrowing image or fabricating a dispatch', () => {
  for (const captureState of ['missing', 'error']) {
    const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail({ results: [result({ capture: { id: 'https://invalid.example/private', state: captureState } })] })) })
    try {
      assert.match(text(value.tree), /命中但抓拍不可用/); assert.match(text(value.tree), /元数据保留/); assert.match(text(value.tree), /result-A/)
      assert.equal(nodes(value.tree, node => ['img', 'video', 'canvas', 'iframe'].includes(node.type)).length, 0)
      assert.doesNotMatch(text(value.tree), /已发送|已推送/)
    } finally { value.unmount() }
  }
})

test('foreign task results cannot satisfy input evaluation or appear inside the current task detail', () => {
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail({ results: [result({ taskId: 'other-task' })] })) })
  try {
    assert.match(text(value.tree), /未全部包含于此快照/)
    assert.equal(nodes(value.tree, node => node.props?.['data-result-id']).length, 0)
    assert.doesNotMatch(text(value.tree), /已评估，已提交结果有命中/)
  } finally { value.unmount() }
})

test('detail with no input/results or blocked/unevaluated task never invents no-hit or zeros', () => {
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail({
    task: task({ state: 'blocked', model: model({ state: 'blocked' }), progress: { ...task().progress, coverage: 'none', evaluated: 0 } }),
    inputs: [], results: [], resultsTotal: null,
  })) })
  try {
    assert.match(text(value.tree), /执行受阻，未执行/); assert.match(text(value.tree), /不表示已评估或未命中/)
    assert.equal(nodes(value.tree, node => node.props?.['data-count']).length, 0)
    assert.doesNotMatch(text(value.tree), /确认未命中/)
  } finally { value.unmount() }
})

test('detail result click carries both the exact history snapshot and stable task/result identity', () => {
  const events = [], value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => events.push(event) })
  try {
    assert.deepEqual(events, []); click(button(value.tree, '查看结果详情'))
    assert.deepEqual(events, [{ ...intentBase(), action: 'view_result', taskId: 'task-A', taskRevision: '8', resultId: 'result-A', resultRevision: '3' }])
  } finally { value.unmount() }
})

test('retained detail result click cannot consume new snapshot B with unchanged task/result revisions', async () => {
  const events = [], value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => events.push(event) })
  try {
    const old = button(value.tree, '查看结果详情')
    await value.update({ view: ready(detail({ snapshot: snapshot({ id: 'snapshot-B', sequence: '9007199254740993124' }) })) })
    click(old); assert.deepEqual(events, [])
    click(button(value.tree, '查看结果详情')); assert.equal(events[0].snapshotId, 'snapshot-B')
  } finally { value.unmount() }
})

test('detail query changes hide the old task before replacement data; mismatched snapshots never mount result children', async () => {
  const events = [], value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => events.push(event) })
  try {
    const old = button(value.tree, '查看结果详情')
    await value.update({ query: detailQuery({ taskId: 'task-B' }) }); click(old)
    assert.equal(state(value.tree, 'data-detail-state'), 'unknown'); assert.deepEqual(events, [])
    assert.doesNotMatch(text(value.tree), /task-A|result-A|虚构其他操作者/)
  } finally { value.unmount() }
})

test('detail clears private data on actor/epoch/generation/permission changes and offline keeps only a stale read-only snapshot', async () => {
  for (const ctx of [context({ accountId: 'viewer-B' }), context({ authEpoch: 'auth-2' }), context({ viewGeneration: 'view-2' }),
    context({ permissions: [] }), context({ service: 'offline' })]) {
    const events = [], value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => events.push(event) })
    try {
      const old = button(value.tree, '查看结果详情'); await value.update({ context: ctx }); click(old)
      assert.deepEqual(events, [])
      if (ctx.service === 'offline') { assert.match(text(value.tree), /详情已过期/); assert.equal(button(value.tree, '查看结果详情').props.disabled, true) }
      else assert.doesNotMatch(text(value.tree), /task-A|result-A|虚构其他操作者|fixture-historical-v1/)
    } finally { value.unmount() }
  }
})

test('unmounted retained detail-result handler has no effects', () => {
  const events = [], value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => events.push(event) })
  const old = button(value.tree, '查看结果详情'); value.unmount(); click(old); assert.deepEqual(events, [])
})

test('history/detail metadata safely interpolates untrusted display strings without URL attributes or image markup', async () => {
  const malicious = '<img src="https://invalid.example/image" onerror="alert(1)">'
  for (const [comp, props] of [[History, { context: context(), query: query(), view: ready(page({ filterDisplay: malicious, items: [row({ sourceDisplay: malicious })] })) }],
    [Detail, { context: context(), query: detailQuery(), view: ready(detail({ sourceDisplay: malicious, inputs: [input({ displayName: malicious })] })) }]]) {
    const html = await renderToString(Vue.createSSRApp(comp, props))
    assert.match(html, /&lt;img/)
    const tags = html.match(/<[^>]+>/g)?.join('') ?? ''
    assert.doesNotMatch(tags, /<(?:img|iframe|video|canvas|a)\b|\s(?:href|src)=/)
  }
})

test('history/detail expose only explicit read intents and have zero transport, media, timer or storage side effects', async () => {
  const touched = [], saved = new Map()
  const trap = name => () => { touched.push(name); throw new Error('Forbidden history display side effect: ' + name) }
  for (const [name, value] of Object.entries({ fetch: trap('fetch'), WebSocket: trap('WebSocket'), EventSource: trap('EventSource'),
    setTimeout: trap('timeout'), setInterval: trap('interval'), localStorage: { getItem: trap('storage-read'), setItem: trap('storage-write') },
    navigator: { mediaDevices: { getUserMedia: trap('media') } } })) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  const emitted = [], history = mount(History, { context: context(), query: query(), view: ready(page()),
    onNextPage: event => emitted.push(event), onViewTask: event => emitted.push(event) })
  const value = mount(Detail, { context: context(), query: detailQuery(), view: ready(detail()), onViewResult: event => emitted.push(event) })
  try {
    assert.deepEqual(emitted, []); click(button(history.tree, '查看下一页')); click(button(history.tree, '查看任务详情')); click(button(value.tree, '查看结果详情'))
    await history.update({ view: ready(page({ total: 17 })) }); await value.update({ view: ready(detail(), { state: 'stale' }) })
    assert.equal(emitted.length, 3); assert.deepEqual(touched, [])
    assert.doesNotMatch(text(history.tree) + text(value.tree), /删除历史|编辑任务|清空历史|开始任务|请求取消任务/)
  } finally {
    history.unmount(); value.unmount()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
})
