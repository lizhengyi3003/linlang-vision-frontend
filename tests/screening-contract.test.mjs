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
let serial = 0
function moduleURL(source, contractURL) {
  let code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
  }).outputText
  code = code.replace(/from\s*['"]vue['"]/g, 'from ' + JSON.stringify(vueURL))
  if (contractURL) code = code.replace(/from\s*['"]\.\/screeningTypes['"]/g, 'from ' + JSON.stringify(contractURL))
  assert.doesNotMatch(code, /(?:from\s*|import\s*)['"]\.\//, 'unexpected runtime dependency')
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial
}
const contractURL = moduleURL(readFileSync(resolve(root, 'src/screeningTypes.ts'), 'utf8'))
const compiled = new Map()
async function component(name) {
  if (!compiled.has(name)) {
    const filename = resolve(root, 'src', name)
    const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename })
    assert.deepEqual(errors, [])
    const script = compileScript(descriptor, { id: 'screening-test-' + ++serial, inlineTemplate: true,
      fs: { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') } })
    compiled.set(name, (await import(moduleURL(script.content, contractURL))).default)
  }
  return compiled.get(name)
}
const Progress = await component('ScreeningProgress.vue')
const Results = await component('ScreeningResults.vue')
const context = (overrides = {}) => ({ accountId: 'dummy-A', authEpoch: 'epoch-A', viewGeneration: 'view-1',
  verified: true, permissions: ['screening.read', 'screening.cancel'], service: 'ready', ...overrides })
const scope = (overrides = {}) => ({ accountId: 'dummy-A', authEpoch: 'epoch-A', viewGeneration: 'view-1', ...overrides })
const model = (overrides = {}) => ({ state: 'frozen', releaseId: 'dummy-target-v1', weightsSha256: 'a'.repeat(64),
  architecture: 'synthetic-only', requestedTier: 'undecided', classes: [{ id: 7, label: '合成目标' }], targetClassIds: [7],
  licenseId: 'dummy-license', licenseState: 'approved', capability: 'approved', ...overrides })
const task = (overrides = {}) => ({ id: 'dummy-task-A', revision: '5', inputKind: 'images', state: 'running',
  operator: { id: 'dummy-A', displayName: '虚构操作者' }, model: model(),
  progress: { coverage: 'partial', evaluated: 2, planned: 3, rejected: 1, hitResults: 1, noHitResults: 1, boxes: 2, captures: 1 },
  cancel: { state: 'none', resourcesReleased: null }, ...overrides })
const result = (overrides = {}) => ({ id: 'dummy-result-1', taskId: 'dummy-task-A', revision: '3', ordinal: 1,
  evaluation: 'evaluated', outcome: 'hit', modelReleaseId: 'dummy-target-v1', observedAt: '2026-12-07T01:00:00Z',
  frame: { width: 640, height: 480, space: 'oriented_original_pixels' },
  detections: [{ classId: 7, score: 0.9, coordinateSpace: 'oriented_original_pixels', xyxy: [10, 20, 100, 200] }],
  capture: { id: 'dummy-capture-1', state: 'available' }, ...overrides })
const ready = (value, overrides = {}) => ({ state: 'ready', scope: scope(), receivedAt: '2026-12-07T01:00:01Z', value, ...overrides })
const results = (overrides = {}) => ({ task: task(), results: [result()], total: 1, hasMore: false, ...overrides })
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
  const state = Vue.reactive({ ...initial }), tree = { children: [] }
  const app = renderer.createApp({ render: () => Vue.h(comp, state) })
  app.mount(tree)
  return { tree, unmount: () => app.unmount(), async update(value) { Object.assign(state, value); await Vue.nextTick() } }
}
function nodes(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...(node.children ?? []).flatMap(child => nodes(child, predicate))]
}
const text = node => String(node.text ?? '') + (node.children ?? []).map(text).join('')
const counts = tree => nodes(tree, node => node.props?.['data-count']).map(node => [node.props['data-count'], text(node)])
function button(tree, label) {
  const node = nodes(tree, node => node.type === 'button' && text(node) === label)[0]
  assert.ok(node, 'missing button: ' + label)
  return node
}
const click = node => [node.props.onClick].flat().forEach(fn => fn?.({}))
const viewState = tree => nodes(tree, node => node.props?.['data-view-state'])[0]?.props['data-view-state']

test('unsubmitted, unknown, blocked and unavailable are distinct states, with no fabricated zero counters', () => {
  for (const [state, expected] of [['not_submitted', '尚未提交'], ['unknown', '状态未知'], ['blocked', '合同待确认'], ['unavailable', '暂不可用']]) {
    const page = mount(Progress, { context: context(), view: { state } })
    try { assert.equal(viewState(page.tree), state); assert.match(text(page.tree), new RegExp(expected)); assert.deepEqual(counts(page.tree), []) }
    finally { page.unmount() }
  }
})

test('queue acknowledgement, partial completion and failure retain distinct lifecycle labels', () => {
  for (const [state, expected] of [['created', '已接受'], ['queued', '确认排队'], ['running', '正在运行'], ['partial', '部分完成'], ['failed', '执行失败']]) {
    const page = mount(Progress, { context: context(), view: ready(task({ state, detail: '合成失败说明' })) })
    try { assert.match(text(page.tree), new RegExp(expected)); assert.match(text(page.tree), /合成失败说明/) }
    finally { page.unmount() }
  }
})

test('unevaluated blocked task and unknown model do not turn zero inputs into no-hit or ready', () => {
  const blocked = task({ state: 'blocked', model: model({ state: 'unknown', releaseId: undefined, weightsSha256: undefined, classes: undefined }),
    progress: { coverage: 'none', evaluated: 0, planned: null, rejected: 0, hitResults: 0, noHitResults: 0, boxes: 0, captures: 0 } })
  const page = mount(Progress, { context: context(), view: ready(blocked) })
  try {
    assert.match(text(page.tree), /尚未执行/); assert.match(text(page.tree), /未知或尚未核验/)
    assert.doesNotMatch(text(page.tree), /确认未命中|已提供冻结能力快照/)
    assert.deepEqual(counts(page.tree), [])
  } finally { page.unmount() }
})

test('complete evaluated no-hit displays real zero independently for hit results, boxes and captures', () => {
  const page = mount(Progress, { context: context(), view: ready(task({ state: 'succeeded',
    progress: { coverage: 'complete', evaluated: 2, planned: 2, rejected: 0, hitResults: 0, noHitResults: 2, boxes: 0, captures: 0 } })) })
  try {
    assert.match(text(page.tree), /完整计划已评估，确认未命中/)
    assert.deepEqual(counts(page.tree), [['evaluated', '2'], ['hit', '0'], ['no-hit', '2'], ['boxes', '0'], ['captures', '0']])
    assert.equal(nodes(page.tree, n => n.type === 'progress')[0].props.value, 100)
  } finally { page.unmount() }
})

test('partial evaluated subset zero is not a full-task no-hit or a fabricated percentage', () => {
  const page = mount(Progress, { context: context(), view: ready(task({ inputKind: 'video', state: 'failed',
    progress: { coverage: 'partial', evaluated: 2, planned: null, rejected: 1, hitResults: 0, noHitResults: 2, boxes: 0, captures: 0 } })) })
  try {
    assert.match(text(page.tree), /已评估部分命中结果0/); assert.match(text(page.tree), /输入失败 1 项/)
    assert.doesNotMatch(text(page.tree), /完整计划已评估，确认未命中/)
    assert.equal(nodes(page.tree, n => n.type === 'progress').length, 0)
  } finally { page.unmount() }
})

test('network camera never invents total percentage even when a numeric plan is passed', () => {
  const page = mount(Progress, { context: context(), view: ready(task({ inputKind: 'network_camera' })) })
  try { assert.equal(nodes(page.tree, n => n.type === 'progress').length, 0); assert.match(text(page.tree), /完成比例未知/) }
  finally { page.unmount() }
})

test('missing, invalid and negative observed counters remain unknown rather than zero', () => {
  const value = task()
  value.progress = { ...value.progress, evaluated: NaN, hitResults: -1, boxes: Infinity }
  const page = mount(Progress, { context: context(), view: ready(value) })
  try { assert.deepEqual(counts(page.tree), []); assert.match(text(page.tree), /评估数量尚未确认/) }
  finally { page.unmount() }
})

test('cancel not sent, delivery unknown, accepted and confirmed resource release are different', () => {
  for (const [cancelState, released, expected] of [['not_sent', null, '命令未发送'], ['sent_unknown', null, '送达情况未知'],
    ['requested', false, '请求已接收'], ['confirmed', false, '释放尚未确认'], ['confirmed', true, '资源释放已确认']]) {
    const page = mount(Progress, { context: context(), view: ready(task({ state: 'cancelled', cancel: { state: cancelState, resourcesReleased: released } })) })
    try {
      assert.match(text(page.tree), new RegExp(expected))
      if (!released) assert.doesNotMatch(text(page.tree), /已取消，资源释放已确认/)
    } finally { page.unmount() }
  }
})

test('fresh allowed explicit cancel emits stable identity exactly once without claiming server cancellation', () => {
  const events = [], value = task(), before = JSON.stringify(value)
  const page = mount(Progress, { context: context(), view: ready(value), onCancel: event => events.push(event) })
  try {
    assert.deepEqual(events, [])
    const btn = button(page.tree, '请求取消任务'); click(btn); click(btn)
    assert.deepEqual(events, [{ ...scope(), action: 'request_cancel', taskId: value.id, taskRevision: value.revision }])
    assert.equal(JSON.stringify(value), before); assert.doesNotMatch(text(page.tree), /已取消，资源释放已确认/)
  } finally { page.unmount() }
})

test('stale task-A cancel cannot consume task-B after a prop swap', async () => {
  const events = []
  const page = mount(Progress, { context: context(), view: ready(task()), onCancel: event => events.push(event) })
  try {
    const old = button(page.tree, '请求取消任务')
    await page.update({ view: ready(task({ id: 'dummy-task-B' })) })
    click(old); assert.deepEqual(events, [])
    click(button(page.tree, '请求取消任务')); assert.equal(events.length, 1); assert.equal(events[0].taskId, 'dummy-task-B')
  } finally { page.unmount() }
})

test('same task with new revision or view generation rejects a retained old cancel', async () => {
  const events = []
  const page = mount(Progress, { context: context(), view: ready(task()), onCancel: event => events.push(event) })
  try {
    const old = button(page.tree, '请求取消任务')
    await page.update({ view: ready(task({ revision: '6' })) }); click(old)
    const oldRevision = button(page.tree, '请求取消任务')
    await page.update({ context: context({ viewGeneration: 'view-2' }), view: ready(task({ revision: '6' }), { scope: scope({ viewGeneration: 'view-2' }) }) })
    click(oldRevision); assert.deepEqual(events, [])
  } finally { page.unmount() }
})

test('permission revocation, actor swap and auth-epoch changes clear private snapshots and suppress retained actions', async () => {
  for (const updated of [context({ permissions: [], role: 'admin' }), context({ accountId: 'dummy-B' }), context({ authEpoch: 'epoch-B' }), context({ verified: false })]) {
    const events = []
    const page = mount(Progress, { context: context(), view: ready(task()), onCancel: event => events.push(event) })
    try {
      const old = button(page.tree, '请求取消任务')
      await page.update({ context: updated }); click(old)
      assert.deepEqual(events, []); assert.doesNotMatch(text(page.tree), /dummy-task-A|虚构操作者|dummy-target-v1/)
      assert.deepEqual(counts(page.tree), [])
    } finally { page.unmount() }
  }
})

test('displayed administrator role grants neither read nor cancellation and other owners need explicit cancel-all', () => {
  for (const actor of [context({ permissions: [], role: '管理员' }), context({ permissions: ['screening.read'], role: '管理员' }), context()]) {
    const events = [], value = task({ operator: { id: 'other-owner', displayName: '虚构他人' } })
    const page = mount(Progress, { context: actor, view: ready(value), onCancel: event => events.push(event) })
    try { for (const btn of nodes(page.tree, n => n.type === 'button')) click(btn); assert.deepEqual(events, []) }
    finally { page.unmount() }
  }
  const events = [], page = mount(Progress, { context: context({ permissions: ['screening.read', 'screening.cancel', 'screening.cancel_all'] }),
    view: ready(task({ operator: { id: 'other-owner', displayName: '虚构他人' } })), onCancel: event => events.push(event) })
  try { click(button(page.tree, '请求取消任务')); assert.equal(events.length, 1) } finally { page.unmount() }
})

test('stale and offline snapshots keep honest stale labels but have no current counters or cancellation', async () => {
  for (const changed of [{ view: ready(task(), { state: 'stale' }) }, { context: context({ service: 'offline' }) }, { context: context({ service: 'unknown' }) }]) {
    const events = [], page = mount(Progress, { context: context(), view: ready(task()), onCancel: event => events.push(event) })
    try {
      const old = button(page.tree, '请求取消任务'); await page.update(changed); click(old)
      assert.equal(viewState(page.tree), 'stale'); assert.match(text(page.tree), /快照已过期/)
      assert.deepEqual(counts(page.tree), []); assert.deepEqual(events, [])
    } finally { page.unmount() }
  }
})

test('unmounted retained cancel and view-detail callbacks emit nothing', () => {
  for (const [comp, value, label, listener] of [[Progress, task(), '请求取消任务', 'onCancel'], [Results, results(), '查看结果详情', 'onViewResult']]) {
    const events = [], page = mount(comp, { context: context(), view: ready(value), [listener]: event => events.push(event) })
    const old = button(page.tree, label); page.unmount(); click(old); assert.deepEqual(events, [])
  }
})

test('evaluated no-hit differs from evaluation error, unevaluated and unknown result', () => {
  for (const [evaluation, outcome, expected] of [['evaluated', 'no_hit', '已评估，未命中'], ['evaluated', 'error', '评估失败'], ['not_evaluated', 'unknown', '未评估'], ['unknown', 'unknown', '结果待核验']]) {
    const page = mount(Results, { context: context(), view: ready(results({ results: [result({ evaluation, outcome, detections: [] })] })) })
    try { assert.match(text(page.tree), new RegExp(expected)) } finally { page.unmount() }
  }
})

test('unknown release, unapproved license or COCO-like foreign class is not a verified target hit', () => {
  for (const options of [
    { task: task({ model: model({ state: 'unknown' }) }) },
    { task: task({ model: model({ licenseState: 'unknown' }) }) },
    { results: [result({ modelReleaseId: 'different-release' })] },
    { results: [result({ detections: [{ classId: 0, score: 0.9, coordinateSpace: 'oriented_original_pixels', xyxy: [1, 1, 2, 2] }] })] },
  ]) {
    const page = mount(Results, { context: context(), view: ready(results(options)) })
    try { assert.match(text(page.tree), /结果待核验/); assert.equal(nodes(page.tree, n => n.props?.['data-bbox'] !== undefined).length, 0) }
    finally { page.unmount() }
  }
})

test('a real hit with missing or failed capture keeps metadata and is not replaced with no-hit', () => {
  for (const capture of [{ id: 'dummy-capture-1', state: 'missing' }, { id: null, state: 'error' }]) {
    const page = mount(Results, { context: context(), view: ready(results({ results: [result({ capture })] })) })
    try {
      assert.match(text(page.tree), /命中但抓拍不可用/); assert.match(text(page.tree), /元数据保留/)
      assert.match(text(page.tree), /dummy-result-1/); assert.doesNotMatch(text(page.tree), /已评估，未命中/)
      assert.equal(nodes(page.tree, n => n.type === 'img' || n.type === 'svg' || n.type === 'canvas').length, 0)
    } finally { page.unmount() }
  }
})

test('only finite ordered in-bounds original-frame coordinates are shown; no other image is loaded', () => {
  const variants = [null, { width: 0, height: 480, space: 'oriented_original_pixels' }, { width: 640, height: Infinity, space: 'oriented_original_pixels' }, { width: 640, height: 480, space: 'unknown' }]
  const invalidBoxes = [[NaN, 1, 2, 3], [-1, 1, 2, 3], [1, 1, 1, 2], [1, 1, 641, 2], [1, 1, 2, Infinity]]
  const values = [...variants.map(frame => result({ frame })), ...invalidBoxes.map(xyxy => result({ detections: [{ ...result().detections[0], xyxy }] })),
    result({ detections: [{ ...result().detections[0], coordinateSpace: 'unknown' }] })]
  for (const value of values) {
    const page = mount(Results, { context: context(), view: ready(results({ results: [value] })) })
    try { assert.equal(nodes(page.tree, n => n.props?.['data-bbox'] !== undefined).length, 0); assert.match(text(page.tree), /未显示这些坐标/) }
    finally { page.unmount() }
  }
  const page = mount(Results, { context: context(), view: ready(results()) })
  try { assert.deepEqual(nodes(page.tree, n => n.props?.['data-bbox'] !== undefined).map(text), ['10, 20, 100, 200']); assert.match(text(page.tree), /640 × 480/) }
  finally { page.unmount() }
})

test('foreign-task rows never borrow current task metadata and missing totals do not turn into zero', () => {
  const page = mount(Results, { context: context(), view: ready(results({ results: [result({ taskId: 'other-task' })], total: null })) })
  try {
    assert.match(text(page.tree), /结果总量未知/); assert.match(text(page.tree), /不表示整个任务未命中/)
    assert.doesNotMatch(text(page.tree), /dummy-result-1/); assert.deepEqual(counts(page.tree), [])
  } finally { page.unmount() }
  const empty = mount(Results, { context: context(), view: ready(results({ task: task({ state: 'blocked', progress: { ...task().progress, coverage: 'none', evaluated: 0 } }), results: [], total: 0 })) })
  try { assert.deepEqual(counts(empty.tree), []); assert.match(text(empty.tree), /结果总量未知/) } finally { empty.unmount() }
})

test('result detail uses captured result/task identity and rejects task, result revision and generation swaps', async () => {
  const events = [], page = mount(Results, { context: context(), view: ready(results()), onViewResult: event => events.push(event) })
  try {
    const oldA = button(page.tree, '查看结果详情')
    await page.update({ view: ready(results({ task: task({ id: 'dummy-task-B' }), results: [result({ taskId: 'dummy-task-B', id: 'dummy-result-B' })] })) })
    click(oldA); assert.deepEqual(events, [])
    const oldB = button(page.tree, '查看结果详情')
    await page.update({ view: ready(results({ task: task({ id: 'dummy-task-B' }), results: [result({ taskId: 'dummy-task-B', id: 'dummy-result-B', revision: '4' })] })) })
    click(oldB); assert.deepEqual(events, [])
    const current = button(page.tree, '查看结果详情'); click(current)
    assert.equal(events.length, 1); assert.equal(events[0].resultId, 'dummy-result-B'); assert.equal(events[0].resultRevision, '4')
    await page.update({ context: context({ viewGeneration: 'view-next' }) }); click(current)
    assert.equal(events.length, 1); assert.doesNotMatch(text(page.tree), /dummy-result-B/)
  } finally { page.unmount() }
})

test('result permission revocation, new actor, stale and offline reject retained detail actions', async () => {
  for (const change of [{ context: context({ permissions: [] }) }, { context: context({ accountId: 'dummy-B' }) }, { context: context({ service: 'offline' }) }, { view: ready(results(), { state: 'stale' }) }]) {
    const events = [], page = mount(Results, { context: context(), view: ready(results()), onViewResult: event => events.push(event) })
    try {
      const old = button(page.tree, '查看结果详情'); await page.update(change); click(old)
      assert.deepEqual(events, []); assert.equal(counts(page.tree).some(([key]) => key === 'results'), false)
      if (change.context?.accountId === 'dummy-B' || change.context?.permissions?.length === 0) assert.doesNotMatch(text(page.tree), /dummy-result-1|虚构操作者/)
    } finally { page.unmount() }
  }
})

test('server-side rendered display escapes untrusted metadata and creates no URL or image element', async () => {
  const malicious = '<img src="https://invalid.example/a" onerror="alert(1)">'
  const html = await renderToString(Vue.createSSRApp(Results, { context: context(), view: ready(results({ results: [result({ detail: malicious, capture: { id: 'https://invalid.example/private', state: 'missing' } })] })) }))
  assert.match(html, /&lt;img/)
  // Escaped text can contain the literal characters src= without creating an attribute.
  const actualTags = html.match(/<[^>]+>/g)?.join('') ?? ''
  assert.doesNotMatch(actualTags, /<(?:img|iframe|video|canvas)\b|\s(?:href|src)=/)
})

test('mount, updates and explicit display actions have zero transport, media, storage or timer side effects', async () => {
  const touched = [], replacements = new Map()
  const trap = name => () => { touched.push(name); throw new Error('Forbidden display side effect: ' + name) }
  for (const [name, value] of Object.entries({ fetch: trap('fetch'), WebSocket: trap('WebSocket'), EventSource: trap('EventSource'),
    setInterval: trap('setInterval'), setTimeout: trap('setTimeout'), localStorage: { getItem: trap('storage-read'), setItem: trap('storage-write') },
    navigator: { mediaDevices: { getUserMedia: trap('media') } } })) {
    replacements.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  const emitted = [], progress = mount(Progress, { context: context(), view: ready(task()), onCancel: value => emitted.push(value) })
  const details = mount(Results, { context: context(), view: ready(results()), onViewResult: value => emitted.push(value) })
  try {
    assert.deepEqual(emitted, []); click(button(progress.tree, '请求取消任务')); click(button(details.tree, '查看结果详情'))
    await progress.update({ view: ready(task({ state: 'cancel_requested', cancel: { state: 'requested', resourcesReleased: false } })) })
    await details.update({ view: ready(results({ hasMore: true })) })
    assert.equal(emitted.length, 2); assert.deepEqual(touched, [])
  } finally {
    progress.unmount(); details.unmount()
    for (const [name, descriptor] of replacements) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
})
