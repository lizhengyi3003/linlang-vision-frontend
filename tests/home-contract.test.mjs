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
function moduleURL(source, routesURL) {
  let code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
  }).outputText
  code = code.replace(/from\s*['"]vue['"]/g, 'from ' + JSON.stringify(vueURL))
  if (routesURL) code = code.replace(/from\s*['"]\.\/homeRoutes['"]/g, 'from ' + JSON.stringify(routesURL))
  assert.doesNotMatch(code, /(?:from\s*|import\s*)['"]\.\//, 'runtime dependencies must stay pure and explicit')
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial
}
const routesURL = moduleURL(readFileSync(resolve(root, 'src/homeRoutes.ts'), 'utf8'))
const routes = await import(routesURL)
const components = new Map()
async function component(name) {
  if (!components.has(name)) {
    const filename = resolve(root, 'src', name)
    const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename })
    assert.equal(errors.length, 0)
    const compiled = compileScript(descriptor, {
      id: 'home-test-' + ++serial, inlineTemplate: true,
      fs: { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') },
    })
    components.set(name, (await import(moduleURL(compiled.content, routesURL))).default)
  }
  return components.get(name)
}
const actor = (permissions = [], role = '普通关员') => ({
  id: 'synthetic-user', username: 'synthetic-user', role, permissions,
})
const context = (permissions = [], overrides = {}) => ({
  user: actor(permissions), authenticated: true, service: 'ready', ...overrides,
})
const allPermissions = ['camera.read', 'camera.publish', 'subjects.read', 'subjects.write',
  'alerts.read', 'alerts.review', 'agent.use', 'accounts.manage', 'roles.manage', 'audit.read']
const props = (overrides = {}) => ({
  user: actor(allPermissions), authenticated: true, service: 'ready', ...overrides,
})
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
  setText(node, text) { node.text = text },
  setElementText(node, text) { node.text = text; node.children = [] },
  patchProp(node, key, _previous, value) { node.props[key] = value },
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
})
function mount(comp, initial = {}) {
  const state = Vue.reactive({ ...initial }), tree = { children: [] }
  const app = renderer.createApp({ render: () => Vue.h(comp, state) })
  app.mount(tree)
  return { tree, props: state, unmount: () => app.unmount(), async update(value) { Object.assign(state, value); await Vue.nextTick() } }
}
function nodes(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...(node.children ?? []).flatMap(child => nodes(child, predicate))]
}
const text = node => String(node.text ?? '') + (node.children ?? []).map(text).join('')
function card(tree, id) {
  const node = nodes(tree, node => node.props?.['data-entry'] === id)[0]
  assert.ok(node, 'expected visible entry ' + id)
  return node
}
function button(tree, label) {
  const node = nodes(tree, node => node.type === 'button' && text(node) === label)[0]
  assert.ok(node, 'expected button ' + label)
  return node
}
function click(node) {
  for (const fn of [node.props.onClick].flat()) fn?.({})
}
const metricValues = tree => nodes(tree, node => node.props?.['data-metric']).map(text)
const summary = (tree, label) => nodes(tree, node => node.props?.['aria-label'] === label)[0]

test('empty hash and all six existing deep links resolve without changing their identity', () => {
  assert.equal(routes.parseHomeHash('').hash, '#home')
  assert.equal(routes.parseHomeHash('#').route.id, 'home')
  for (const id of ['home', 'dashboard', 'records', 'alerts', 'assistant', 'administration', 'audit']) {
    const result = routes.parseHomeHash('#' + id)
    assert.equal(result.ok, true); assert.equal(result.route.id, id); assert.equal(result.hash, '#' + id)
  }
})

test('screening mode canonicalization accepts only the three intended modes and one valid query', () => {
  assert.equal(routes.parseHomeHash('#screening').hash, '#screening?mode=images')
  for (const mode of ['images', 'video', 'camera']) {
    const result = routes.parseHomeHash('#screening?mode=' + mode)
    assert.deepEqual(result.route, { id: 'screening', mode })
  }
  assert.equal(routes.parseHomeHash('#screening?mode=%63amera').hash, '#screening?mode=camera')
  for (const hash of ['#screening?', '#screening?mode=face', '#screening?mode=object',
    '#screening?mode=camera&mode=video', '#screening?next=home', '#screening?mode=camera&x=1',
    '#screening?mode=', '#screening?Mode=camera', '#screening?mode=%ZZ']) {
    assert.equal(routes.parseHomeHash(hash).ok, false, hash)
  }
})

test('malformed, unknown and query-bearing legacy hashes never fall back to dashboard', () => {
  for (const hash of ['dashboard', '/#home', '#/records', '#missing', '#home?mode=images',
    '#records?next=dashboard', '#home#dashboard', '#home\n', '#screening\\camera', '#' + 'x'.repeat(513)]) {
    const result = routes.resolveHomeRoute(hash, context(allPermissions))
    assert.equal(result.ok, false, hash); assert.equal(result.route, undefined)
  }
})

test('deep-link authorization uses permissions rather than displayed role or personnel position', () => {
  assert.equal(routes.resolveHomeRoute('#administration', context([], { user: actor([], '管理员') })).state, 'forbidden')
  assert.equal(routes.resolveHomeRoute('#administration', context(['accounts.manage'], { user: actor(['accounts.manage'], '项目经理') })).state, 'available')
  assert.equal(routes.resolveHomeRoute('#records', context(['subjects.read'])).state, 'available')
  assert.equal(routes.resolveHomeRoute('#dashboard', context(['subjects.read'])).state, 'forbidden')
})

test('missing authentication, revalidation and revoked permissions reject privileged deep links', () => {
  for (const change of [{ authenticated: false }, { user: null }, { revalidating: true }]) {
    const value = context(allPermissions, change)
    assert.equal(routes.resolveHomeRoute('#administration', value).state, 'unverified')
    assert.deepEqual(routes.createHomeEntries(value), [])
  }
  assert.equal(routes.resolveHomeRoute('#assistant', context([])).state, 'forbidden')
})

test('administrator and ready models cannot unlock any unimplemented domain', () => {
  const value = context(allPermissions, { user: actor(allPermissions, '管理员'), models: { face: 'ready', object: 'ready' } })
  for (const hash of ['#screening?mode=images', '#screening?mode=video', '#screening?mode=camera',
    '#flow', '#screening-history', '#office', '#big-screen']) {
    const decision = routes.resolveHomeRoute(hash, value)
    assert.ok(['unsupported', 'blocked'].includes(decision.state), hash)
    assert.ok(decision.reason.length > 0)
  }
})

test('management entries distinguish account permission, role-only access and audit access', () => {
  const none = routes.createHomeEntries(context([]))
  assert.equal(none.some(item => item.group === 'management'), false)
  const roles = routes.createHomeEntries(context(['roles.manage']))
  assert.equal(roles.find(item => item.id === 'administration').label, '角色与权限')
  const accounts = routes.createHomeEntries(context(['accounts.manage']))
  assert.equal(accounts.find(item => item.id === 'administration').label, '账号管理')
  assert.deepEqual(routes.createHomeEntries(context(['audit.read'])).filter(item => item.group === 'management').map(item => item.id), ['audit'])
})

test('offline state blocks existing business navigation but does not grant missing permissions', () => {
  const value = context(['camera.read'], { service: 'offline' }), before = JSON.stringify(value)
  assert.equal(routes.resolveHomeRoute('#home', value).state, 'available')
  assert.equal(routes.resolveHomeRoute('#dashboard', value).state, 'unavailable')
  assert.equal(routes.resolveHomeRoute('#records', value).state, 'forbidden')
  assert.equal(routes.resolveHomeRoute('#flow', value).state, 'blocked')
  assert.equal(JSON.stringify(value), before)
})

test('Home emits navigation only on explicit allowed clicks; unavailable domains emit explanation only', async () => {
  const navigation = [], explanations = []
  const page = mount(await component('Home.vue'), props({ onNavigate: hash => navigation.push(hash), onExplain: entry => explanations.push(entry) }))
  try {
    assert.deepEqual(navigation, []); assert.deepEqual(explanations, [])
    click(button(card(page.tree, 'dashboard'), '进入'))
    assert.deepEqual(navigation, ['#dashboard'])
    const planned = card(page.tree, 'screening-images')
    assert.equal(button(planned, '进入').props.disabled, true)
    click(button(planned, '进入')); assert.deepEqual(navigation, ['#dashboard'])
    click(button(planned, '查看说明'))
    assert.equal(explanations[0].state, 'unsupported'); assert.equal(explanations[0].hash, '#screening?mode=images')
    assert.deepEqual(navigation, ['#dashboard'])
  } finally { page.unmount() }
})

test('lost permissions hide private summaries and reject a click retained from an older render', async () => {
  const navigation = []
  const page = mount(await component('Home.vue'), props({
    recent: { state: 'ready', value: [{ id: 'synthetic-alert', code: 'TEST', label: 'synthetic-private-label', state: 'pending', created_at: 1700000000 }], accountId: 'synthetic-user', receivedAt: 1700000000 },
    onNavigate: value => navigation.push(value),
  }))
  try {
    const oldClick = button(card(page.tree, 'alerts'), '进入')
    assert.match(text(page.tree), /synthetic-private-label/)
    await page.update({ user: actor([]) })
    click(oldClick)
    assert.deepEqual(navigation, [])
    assert.doesNotMatch(text(page.tree), /synthetic-private-label/)
    assert.equal(nodes(page.tree, node => node.props?.['data-entry'] === 'administration').length, 0)
  } finally { page.unmount() }
})

test('real zero renders as zero while unknown or malformed counts never become fake zero statistics', async () => {
  const page = mount(await component('Home.vue'), props({
    counts: { state: 'ready', value: { pending: 0, confirmed: 2, dismissed: 0 }, accountId: 'synthetic-user', receivedAt: 1700000000 },
  }))
  try {
    assert.deepEqual(metricValues(page.tree), ['0', '2', '0'])
    await page.update({ counts: { state: 'unknown' } })
    assert.deepEqual(metricValues(page.tree), [])
    assert.equal(summary(page.tree, '候选复核分布').props['data-summary-state'], 'unknown')
    await page.update({ counts: { state: 'ready', value: { pending: NaN, confirmed: 0, dismissed: 0 }, accountId: 'synthetic-user', receivedAt: 1700000000 } })
    assert.deepEqual(metricValues(page.tree), [])
    assert.match(text(summary(page.tree, '候选复核分布')), /格式尚未确认/)
  } finally { page.unmount() }
})

test('cached counts remain explicitly stale after service loss without rewriting the received timestamp', async () => {
  const page = mount(await component('Home.vue'), props({
    counts: { state: 'stale', value: { pending: 0, confirmed: 4, dismissed: 1 }, accountId: 'synthetic-user', receivedAt: 1700000000 },
  }))
  try {
    const oldTime = text(summary(page.tree, '候选复核分布')).split('客户端取得时间')[1]
    assert.equal(summary(page.tree, '候选复核分布').props['data-summary-state'], 'stale')
    assert.deepEqual(metricValues(page.tree), ['0', '4', '1'])
    await page.update({ service: 'offline', counts: { state: 'ready', value: { pending: 0, confirmed: 4, dismissed: 1 }, accountId: 'synthetic-user', receivedAt: 1700000000 } })
    assert.equal(summary(page.tree, '候选复核分布').props['data-summary-state'], 'stale')
    assert.equal(text(summary(page.tree, '候选复核分布')).split('客户端取得时间')[1], oldTime)
  } finally { page.unmount() }
})

test('empty, stale-empty and failed recent summaries have different visible states', async () => {
  const page = mount(await component('Home.vue'), props({ recent: { state: 'empty', accountId: 'synthetic-user', receivedAt: 1700000000 } }))
  try {
    assert.match(text(summary(page.tree, '候选告警列表')), /暂无候选告警/)
    await page.update({ recent: { state: 'stale', value: [], accountId: 'synthetic-user', receivedAt: 1700000000 } })
    assert.match(text(summary(page.tree, '候选告警列表')), /上次成功数据/)
    assert.doesNotMatch(text(summary(page.tree, '候选告警列表')), /暂无候选告警/)
    await page.update({ recent: { state: 'unavailable' } })
    assert.match(text(summary(page.tree, '候选告警列表')), /摘要暂不可用/)
    assert.doesNotMatch(text(summary(page.tree, '候选告警列表')), /暂无候选告警/)
  } finally { page.unmount() }
})

test('summary refresh remains an explicit guarded event through offline and revalidation transitions', async () => {
  let refreshes = 0
  const page = mount(await component('Home.vue'), props({ onRefreshSummary: () => refreshes++ }))
  try {
    const original = button(page.tree, '刷新摘要')
    assert.equal(refreshes, 0); click(original); assert.equal(refreshes, 1)
    await page.update({ service: 'offline' })
    assert.equal(button(page.tree, '刷新摘要').props.disabled, true)
    click(original); assert.equal(refreshes, 1)
    await page.update({ service: 'ready', revalidating: true })
    click(original); assert.equal(refreshes, 1)
    assert.equal(nodes(page.tree, node => node.props?.['data-entry']).length, 0)
  } finally { page.unmount() }
})

test('unverified Home does not disclose a supplied cached account or summary', async () => {
  const html = await renderToString(Vue.createSSRApp(await component('Home.vue'), props({
    authenticated: false, user: { ...actor(allPermissions), username: 'synthetic-cached-identity' },
    counts: { state: 'ready', value: { pending: 123, confirmed: 0, dismissed: 0 }, accountId: 'synthetic-user', receivedAt: 1700000000 },
  })))
  assert.match(html, /登录或会话权限尚未确认/)
  assert.doesNotMatch(html, /synthetic-cached-identity|data-entry=|data-metric=/)
})

test('explanation is not a business page and back is emitted only by a user action', async () => {
  let backs = 0
  const page = mount(await component('FeatureUnavailable.vue'), { title: '匿名人流统计', state: 'blocked', reason: 'synthetic-window-contract', onBack: () => backs++ })
  try {
    assert.equal(backs, 0)
    assert.match(text(page.tree), /合同待确认|不代表该业务已经开放/)
    assert.equal(nodes(page.tree, node => node.type === 'button').length, 1)
    click(button(page.tree, '返回业务首页')); assert.equal(backs, 1)
  } finally { page.unmount() }
})

test('footer uses only the supplied package version and truthful scope text', async () => {
  const Footer = await component('SystemFooter.vue')
  const good = await renderToString(Vue.createSSRApp(Footer, { version: '0.1.0', management: true }))
  assert.match(good, /临澜港 · 视觉分析台|海关缉私嫌疑人筛查综合系统/)
  assert.match(good, /应用包版本 v0\.1\.0/)
  assert.match(good, /账号授权访问|管理操作按已实现范围留痕/)
  assert.doesNotMatch(good, /仅局域网|全部操作|最新版本|备案|版权/)
  const absent = await renderToString(Vue.createSSRApp(Footer, { version: 'ca2a09121244fb8a8054e5bbfa9a44027ddf9403' }))
  assert.match(absent, /应用包版本未标识/)
  assert.doesNotMatch(absent, /ca2a091|管理操作按/)
})

test('mounting, updating and unmounting all display components has zero request, timer, media or location effects', async () => {
  const Home = await component('Home.vue'), Missing = await component('FeatureUnavailable.vue'), Footer = await component('SystemFooter.vue')
  const saved = new Map(), calls = [], mounted = []
  const blocked = name => function () { calls.push(name); throw new Error('Unexpected side effect: ' + name) }
  const install = (key, value) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }) }
  const location = {}; Object.defineProperty(location, 'hash', { get: () => '#home', set: blocked('location') })
  try {
    for (const key of ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket', 'setTimeout', 'setInterval']) install(key, blocked(key))
    install('navigator', { mediaDevices: { getUserMedia: blocked('getUserMedia'), enumerateDevices: blocked('enumerateDevices') } })
    install('location', location)
    install('window', { location, setTimeout: blocked('window.setTimeout'), setInterval: blocked('window.setInterval') })
    mounted.push(mount(Home, props()), mount(Missing, { title: '缉私办通' }), mount(Footer, { version: '0.1.0' }))
    await mounted[0].update({ service: 'offline', recent: { state: 'unavailable' } })
    await mounted[0].update({ service: 'ready' })
    for (const page of mounted) page.unmount()
    mounted.length = 0
    assert.deepEqual(calls, [])
  } finally {
    for (const page of mounted) page.unmount()
    for (const [key, descriptor] of saved) descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]
  }
})

test('an account switch with identical permissions cannot expose the prior account summaries', async () => {
  const page = mount(await component('Home.vue'), props({
    counts: { state: 'ready', value: { pending: 7, confirmed: 0, dismissed: 0 }, accountId: 'synthetic-user', receivedAt: 1700000000 },
    recent: { state: 'ready', value: [{ id: 'old-alert', code: 'OLD', label: 'prior-account-only', state: 'pending', created_at: 1700000000 }], accountId: 'synthetic-user', receivedAt: 1700000000 },
  }))
  try {
    assert.match(text(page.tree), /prior-account-only/)
    await page.update({ user: { ...actor(allPermissions), id: 'another-synthetic-user', username: 'another-synthetic-user' } })
    assert.deepEqual(metricValues(page.tree), [])
    assert.doesNotMatch(text(page.tree), /prior-account-only/)
  } finally { page.unmount() }
})
