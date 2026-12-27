import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {parse, compileScript, compileTemplate} from '@vue/compiler-sfc';
import * as Vue from 'vue';

const root = resolve(import.meta.dirname, '..');
const vueURL = pathToFileURL(createRequire(import.meta.url).resolve('vue')).href;
const source = name => readFileSync(resolve(root, name), 'utf8');
let serial = 0;
const dataURL = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial;
const flush = async () => { for (let n = 0; n < 16; n++) await Promise.resolve(); await new Promise(setImmediate); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject}; };
const permissions = ['camera.read', 'camera.publish', 'subjects.read', 'subjects.write', 'alerts.read', 'agent.use', 'accounts.manage', 'roles.manage', 'audit.read'];
const actor = (id = 'A', keys = permissions) => ({id, username: 'synthetic-' + id, role: '管理员', permissions: [...keys]});
const cameraValue = (state = 'offline') => ({state, size: [1280, 720], faces: [], detections: [], fps: 0});
const ready = () => ({site: 'online', home: 'reachable', api: 'ready', models: {face: 'ready', object: 'ready'}, camera: 'offline', checked_at: 1, age_ms: 0, stale: false});

// Synthetic transport deliberately permits late replies after abort: App must own its callbacks.
const apiSource = `
import {reactive, computed, nextTick} from 'vue';
export class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const connection = reactive({phase:'checking', auth:'unknown', locked:false, managed:false, visible:true,
  generation:0, refreshVersion:0, probeVersion:0, probing:false, revalidating:false, notice:'', lastEventAt:0,
  status:{models:{face:'unknown', object:'unknown'}, checked_at:null, stale:true}});
export const businessReady = computed(() => connection.phase === 'ready' && connection.auth === 'authenticated' && !connection.locked);
export const serviceMessage = computed(() => connection.phase === 'ready' ? '业务服务可达' : '服务状态尚未确认');
export const stateLabels = {ready:'就绪',unknown:'未知'};
export const driver = {calls:[], handler:null, probes:0};
const listeners = new Set();
export const onUnauthorized = fn => {listeners.add(fn); return () => listeners.delete(fn);};
export function invalidateRequests() {connection.generation++;}
export function setAuthentication(auth) {if (auth !== 'authenticated' && connection.auth === 'authenticated') invalidateRequests(); connection.auth = auth;}
export function setLocalLock(value) {connection.locked = value;}
export function ensureAvailable() {return businessReady.value && !connection.revalidating;}
export const json = (method, value) => ({method, body:JSON.stringify(value)});
export const errorText = error => error.message;
export const formatTime = value => String(value);
export const settlePageReads = async () => {await nextTick();};
export function api(path, options={}) {driver.calls.push({path, options}); return Promise.resolve().then(() => driver.handler(path, options));}
let probe;
export function probeStatus() {
  if (probe) return probe;
  driver.probes++; connection.probing = true;
  probe = api('/_service/status').then(status => {
    connection.status = status;
    if (status.home !== 'reachable' || status.api !== 'ready' || status.stale) {
      invalidateRequests(); setAuthentication('unknown'); connection.phase = 'offline';
    } else connection.phase = 'ready';
  }).finally(() => {probe = undefined; connection.probing = false; connection.probeVersion++;});
  return probe;
}
export function startStatusMonitoring() {connection.managed = true; void probeStatus(); return () => {};}
export function unauthorized() {setAuthentication('anonymous'); for (const listener of listeners) listener();}
`;

function environment(hash = '', pathname = '/') {
  const descriptors = new Map(), streams = [], events = [], sockets = [], mediaRequests = [], timers = new Map();
  let timerID = 0, historyIndex = 0;
  const install = (key, value) => {descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, {value, configurable:true, writable:true});};
  const location = {hash, pathname, protocol:'https:', host:'synthetic.invalid'};
  const window = new EventTarget(), document = new EventTarget();
  const historyEntries = [{hash, state:null}], travel = [], historyCalls = [];
  const dispatch = () => {window.dispatchEvent(new Event('popstate')); window.dispatchEvent(new Event('hashchange'));};
  const history = {
    get state() {return historyEntries[historyIndex].state;}, get length() {return historyEntries.length;},
    replaceState(state, _title, target) {historyCalls.push(['replace', target]); historyEntries[historyIndex] = {hash:target, state}; location.hash = target;},
    pushState(state, _title, target) {historyCalls.push(['push', target]); historyEntries.splice(++historyIndex); historyEntries.push({hash:target, state}); location.hash = target;},
    go(delta) {historyCalls.push(['go', delta]); travel.push(delta);},
  };
  Object.assign(window, {history, setInterval(fn, delay) {const id = ++timerID; timers.set(id, {fn, delay}); return id;}, clearInterval(id) {timers.delete(id);}});
  document.visibilityState = 'visible';
  document.createElement = type => type === 'video'
    ? {srcObject:null, readyState:2, videoWidth:1280, videoHeight:720, play:async () => {}}
    : {getContext:() => ({fillRect() {}, drawImage() {}}), toBlob:fn => fn(new Blob(['synthetic']))};
  const media = (id = 'synthetic-camera') => {
    const track = new EventTarget(); Object.assign(track, {stopped:0, getSettings:() => ({deviceId:id}), stop() {this.stopped++;}});
    const stream = {track, getTracks:() => [track], getVideoTracks:() => [track]}; streams.push(stream); return stream;
  };
  const devices = {enumerateDevices:async () => [], async getUserMedia(options) {mediaRequests.push(options); return media();}};
  class Socket {
    static OPEN = 1;
    readyState = 0; bufferedAmount = 0;
    constructor(url) {this.url = url; sockets.push(this);}
    open() {this.readyState = 1; this.onopen?.();}
    close() {this.readyState = 3; this.onclose?.({code:1000});}
    send() {throw new Error('Tests must not send camera frames');}
  }
  class Events {
    listeners = {}; closed = false;
    constructor(url) {this.url = url; events.push(this);}
    addEventListener(name, fn) {this.listeners[name] = fn;}
    close() {this.closed = true;}
    message(data) {this.onmessage?.({data:JSON.stringify(data)});}
    error() {this.onerror?.({});}
  }
  install('window', window); install('document', document); install('Document', document.constructor); install('location', location);
  install('navigator', {mediaDevices:devices}); install('WebSocket', Socket); install('EventSource', Events);
  install('fetch', () => {throw new Error('No real HTTP permitted');});
  return {window, location, history, historyCalls, streams, sockets, events, mediaRequests, devices, media, timers, travel,
    async historyStep() {
      const delta = travel.shift(); if (delta === undefined) return;
      const next = historyIndex + delta; assert.ok(next >= 0 && next < historyEntries.length, 'exact known history delta');
      historyIndex = next; location.hash = historyEntries[next].hash; dispatch(); await flush();
    },
    async drainHistory() {for (let n = 0; travel.length; n++) {assert.ok(n < 10, 'no pop/hash replay loop'); await this.historyStep();}},
    async unknownHash(target) {historyEntries.splice(++historyIndex); historyEntries.push({hash:target, state:null}); location.hash = target; dispatch(); await flush();},
    restore() {for (const [key, descriptor] of descriptors) descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key];},
  };
}

const renderer = Vue.createRenderer({
  createElement:type => Object.assign(new EventTarget(), {type, tagName:type.toUpperCase(), props:{}, children:[], parent:null, getRootNode:() => globalThis.document}), createText:text => ({text, children:[]}), createComment:comment => ({comment, children:[]}),
  insert(node, parent, anchor) {if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); const index = anchor ? parent.children.indexOf(anchor) : -1; node.parent = parent; index < 0 ? parent.children.push(node) : parent.children.splice(index, 0, node);},
  remove(node) {if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); node.parent = null;},
  setText(node, text) {node.text = text;}, setElementText(node, text) {node.text = text; node.children = [];},
  patchProp(node, key, _old, value) {node.props[key] = value;}, parentNode:node => node.parent,
  nextSibling:node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
const nodes = (node, predicate) => [...(predicate(node) ? [node] : []), ...(node.children ?? []).flatMap(child => nodes(child, predicate))];
const text = node => (node.text ?? '') + (node.children ?? []).map(text).join('');
function transpile(value, imports = {}) {
  let code = ts.transpileModule(value, {compilerOptions:{target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext}}).outputText;
  code = code.replace(/from\s*['"]vue['"]/g, 'from ' + JSON.stringify(vueURL));
  for (const [name, url] of Object.entries(imports)) code = code.replaceAll("from '" + name + "'", 'from ' + JSON.stringify(url)).replaceAll('from "' + name + '"', 'from ' + JSON.stringify(url));
  code = code.replace(/import\s+(\w+)\s+from\s*['"]\.\.\/package\.json['"];?/g, (_all, name) => 'const ' + name + ' = ' + source('package.json') + ';');
  code = code.replace(/import\s*\{([^}]+)\}\s*from\s*['"]lucide-vue-next['"];?/g,
    (_all, names) => 'const ' + names.split(',').map(name => name.trim()).filter(Boolean).map(name => name + ' = {render: () => null}').join(',') + ';');
  assert.doesNotMatch(code, /(?:from\s*|import\s*)['"]\.{1,2}\//, 'all runtime modules mapped to real source or explicit transport/page doubles');
  return dataURL(code);
}
async function loadApp(apiModuleSource = apiSource) {
  const apiURL = transpile(apiModuleSource), api = await import(apiURL);
  const imports = {'./api':apiURL};
  for (const name of ['camera', 'homeRoutes', 'homeNavigation', 'screeningTypes', 'screeningHistoryTypes', 'screeningRouteState']) imports['./' + name] = transpile(source('src/' + name + '.ts'), imports);
  for (const name of ['Dashboard', 'Records', 'Alerts', 'Assistant', 'Administration']) {
    imports['./' + name + '.vue'] = transpile(`import {h} from 'vue'; export default {name:'${name}', inheritAttrs:false,
      props:{currentUserId:String, audit:Boolean}, setup(props){return () => h('section', {'data-page':'${name}', 'data-current-user-id':props.currentUserId, 'data-audit':props.audit}, '${name}');}};`);
  }
  async function component(name) {
    const filename = 'src/' + name + '.vue', {descriptor, errors} = parse(source(filename), {filename}); assert.equal(errors.length, 0);
    const script = compileScript(descriptor, {id:name, fs: {fileExists:existsSync, readFile:path => readFileSync(path, 'utf8')}});
    const compiled = compileTemplate({source:descriptor.template.content, filename, id:name, compilerOptions:{bindingMetadata:script.bindings}});
    assert.deepEqual(compiled.errors, []);
    const value = (await import(transpile(script.content, imports))).default;
    value.render = (await import(transpile(compiled.code, imports))).render;
    return value;
  }
  for (const name of ['Home', 'FeatureUnavailable', 'SystemFooter', 'ScreeningProgress', 'ScreeningResults', 'ScreeningHistory', 'TaskDetail']) {
    const value = await component(name);
    // Export the real compiled component to the real App, preserving Vue object identity.
    const key = '__home_component_' + ++serial; globalThis[key] = value;
    imports['./' + name + '.vue'] = dataURL(`export default globalThis[${JSON.stringify(key)}]; delete globalThis[${JSON.stringify(key)}];`);
  }
  return {api, App:await component('App'), Home:await component('Home'), navigation:await import(imports['./homeNavigation'])};
}
async function app({hash = '', pathname = '/', user = actor(), handler} = {}) {
  const env = environment(hash, pathname); let mounted;
  try {
    const loaded = await loadApp(); const {api} = loaded;
    api.driver.actor = user;
    api.driver.handler = (path, options) => {
      const result = handler?.(path, options, loaded); if (result !== undefined) return result;
      if (path === '/_service/status') return ready();
      if (path === '/api/me' || path === '/api/login') return api.driver.actor;
      if (path === '/api/camera') return cameraValue();
      if (path === '/api/alerts/counts') return {pending:0, confirmed:0, dismissed:0};
      throw new Error('Unexpected business request ' + path);
    };
    const tree = {children:[]}, application = renderer.createApp(loaded.App), vm = application.mount(tree);
    mounted = {state:vm.$.setupState, tree, unmount:() => application.unmount()}; await flush();
    return {...loaded, ...mounted, env, async close() {mounted.unmount(); await flush(); env.restore();}};
  } catch (error) {mounted?.unmount(); env.restore(); throw error;}
}
const pages = tree => nodes(tree, node => !!node.props?.['data-page']).map(node => node.props['data-page']);
const dialog = tree => nodes(tree, node => node.props?.role === 'dialog');
async function startCapture(t) {await t.state.control.start(); t.env.sockets.at(-1)?.open(); await flush(); assert.equal(t.state.control.active.value, true);}
async function returnHome(t) {t.state.navigate('home'); await flush(); assert.equal(dialog(t.tree).length, 1); return t.state.navState.pending.id;}

test('actual App defaults to Home, static package footer, no new summary GET or implicit resources', async () => {
  const t = await app();
  try {
    assert.equal(t.state.navState.notice, '', 'initial service and identity checks do not cancel navigation');
    assert.equal(t.state.page, 'home'); assert.match(text(t.tree), /业务首页/); assert.deepEqual(pages(t.tree), []);
    assert.match(text(t.tree), new RegExp('应用包版本 v' + JSON.parse(source('package.json')).version.replaceAll('.', '\\.')));
    assert.equal(nodes(t.tree, node => node.type === 'button' && text(node) === '刷新摘要').length, 0);
    assert.deepEqual(t.api.driver.calls.map(call => call.path), ['/_service/status', '/api/me', '/api/camera', '/api/alerts/counts']);
    assert.equal(t.env.events.length, 1); assert.equal(t.env.sockets.length, 0); assert.equal(t.env.mediaRequests.length, 0);
    const before = t.api.driver.calls.length;
    nodes(t.tree, node => node.type === 'article').forEach(node => node.props.onMouseenter?.()); await flush();
    assert.equal(t.api.driver.calls.length, before);
  } finally {await t.close();}
});

test('public shell remains navigable before identity is known and does not mount privileged pages', async () => {
  const pending = deferred();
  const t = await app({handler:path => path === '/_service/status' ? pending.promise : undefined});
  try {
    const nav = nodes(t.tree, node => node.type === 'nav' && node.props['aria-label'] === '主菜单')[0];
    assert.ok(nav, 'real App renders full navigation before status or /me');
    assert.match(text(t.tree), /登录分析台/); assert.match(text(t.tree), /登录后核验权限/);
    const records = nodes(nav, node => node.type === 'button' && /识别档案/.test(text(node)))[0];
    records.props.onClick(); await flush();
    assert.equal(t.state.navState.accepted.hash, '#records');
    assert.deepEqual(pages(t.tree), []); assert.match(text(t.tree), /识别档案/);
    assert.ok(nodes(t.tree, node => node.props?.['data-module-unavailable'] === 'records').length);
    assert.deepEqual(t.api.driver.calls.map(call => call.path), ['/_service/status']);
    assert.equal(t.env.mediaRequests.length, 0); assert.equal(t.env.events.length, 0);
    pending.resolve({...ready(), home:'unreachable', api:'unavailable'}); await flush();
    assert.deepEqual(pages(t.tree), []); assert.equal(t.state.user, null);
  } finally {pending.resolve({...ready(), home:'unreachable', api:'unavailable'}); await t.close();}
});

test('outage keeps the workspace and original component hidden, recovery verifies once before exposing it', async () => {
  const me = deferred(); let outage = false, recovering = false;
  const t = await app({hash:'#records', handler:path => path === '/_service/status' && outage ? {...ready(), home:'unreachable', api:'unavailable'}
    : path === '/api/me' && recovering ? me.promise : undefined});
  try {
    const original = nodes(t.tree, node => node.props?.['data-page'] === 'Records')[0];
    assert.ok(original); outage = true;
    await t.state.recheck(); await flush();
    assert.ok(nodes(t.tree, node => node === original).length, 'draft-owning component remains mounted');
    const hidden = nodes(t.tree, node => node.props?.['data-business-content'] !== undefined)[0];
    assert.equal(hidden.props.hidden, true); assert.equal(hidden.props.inert, true); assert.equal(hidden.props['aria-hidden'], true);
    assert.ok(nodes(t.tree, node => node.props?.['data-module-unavailable'] === 'records').length);
    assert.ok(nodes(t.tree, node => node.type === 'nav' && node.props['aria-label'] === '主菜单').length);
    assert.equal(t.env.events[0].closed, true);
    const before = t.api.driver.calls.length; t.state.navigate('home'); await flush();
    assert.ok(nodes(t.tree, node => node === original).length, 'public Home does not discard the hidden draft');
    t.state.navigate('assistant'); await flush(); t.state.navigate('records'); await flush();
    assert.equal(t.api.driver.calls.length, before);
    outage = false; recovering = true;
    await t.state.recheck(); await flush();
    assert.equal(hidden.props.inert, true, 'ready origin alone does not validate the session');
    assert.equal(t.api.driver.calls.filter(call => call.path === '/api/me').length, 2);
    me.resolve(actor()); await flush();
    assert.equal(t.api.connection.auth, 'authenticated'); assert.equal(hidden.props.hidden, false); assert.equal(hidden.props.inert, false);
    assert.ok(nodes(t.tree, node => node === original).length);
    assert.equal(t.env.events.filter(event => !event.closed).length, 1);
  } finally {me.resolve(actor()); await t.close();}
});

test('expired session clears private components while public navigation stays usable', async () => {
  const t = await app({hash:'#administration'});
  try {
    assert.deepEqual(pages(t.tree), ['Administration']);
    t.api.unauthorized(); await flush();
    assert.equal(t.state.user, null); assert.deepEqual(pages(t.tree), []);
    assert.ok(nodes(t.tree, node => node.type === 'nav' && node.props['aria-label'] === '主菜单').length);
    assert.match(text(t.tree), /登录分析台/);
    const calls = t.api.driver.calls.length; t.state.navigate('alerts'); await flush();
    assert.deepEqual(pages(t.tree), []); assert.equal(t.api.driver.calls.length, calls);
  } finally {await t.close();}
});

test('origin page paths select an honest public module and never authenticate from a URL', async () => {
  for (const [pathname, hash, target] of [
    ['/', '', 'home'], ['/login', '', 'home'], ['/admin', '', 'administration'],
    ['/admin/users', '', 'administration'], ['/big-screen', '', 'big-screen'],
    ['/login', '#records', 'records'], ['/', '#dashboard?admin=true', null],
  ]) {
    const t = await app({pathname, hash, handler:path => path === '/_service/status'
      ? {...ready(), home:'unreachable', api:'unavailable'} : undefined});
    try {
      assert.equal(t.state.route.ok ? t.state.route.route.id : null, target);
      if (target) assert.equal(t.state.navState.notice, '', 'initial offline service check does not cancel navigation');
      assert.equal(t.state.user, null); assert.deepEqual(pages(t.tree), []);
      assert.deepEqual(t.api.driver.calls.map(call => call.path), ['/_service/status']);
      assert.equal(t.env.location.pathname, pathname);
      assert.equal(t.env.mediaRequests.length, 0); assert.equal(t.env.events.length, 0);
    } finally {await t.close();}
  }
});

test('offline navigation does not expose retired actor contents when recovery authenticates a different account', async () => {
  let outage = false; const me = deferred();
  const t = await app({hash:'#records', handler:path => path === '/_service/status' && outage
    ? {...ready(), home:'unreachable', api:'unavailable'} : undefined});
  try {
    const old = nodes(t.tree, node => node.props?.['data-page'] === 'Records')[0];
    outage = true; await t.state.recheck(); await flush();
    t.api.driver.actor = actor('B', []); outage = false;
    t.api.driver.handler = path => path === '/_service/status' ? ready() : path === '/api/me' ? me.promise
      : Promise.reject(new Error('new actor has no business permission'));
    await t.state.recheck(); await flush();
    me.resolve(actor('B', [])); await flush();
    assert.equal(t.state.user.id, 'B'); assert.equal(t.state.route.state, 'forbidden');
    assert.deepEqual(pages(t.tree), []);
    assert.equal(nodes(t.tree, node => node === old).length, 0);
    assert.equal(t.state.homeCounts.state, 'forbidden');
  } finally {me.resolve(actor('B', [])); await t.close();}
});

test('actual App preserves all six old authorized deep links and account identity prop', async () => {
  for (const [hash, page] of [['dashboard','Dashboard'], ['records','Records'], ['alerts','Alerts'], ['assistant','Assistant'], ['administration','Administration'], ['audit','Administration']]) {
    const t = await app({hash:'#' + hash});
    try {
      assert.deepEqual(pages(t.tree), [page]); assert.equal(t.state.current.id, hash); assert.equal(t.state.user.id, 'A');
      if (page === 'Administration') {
        const node = nodes(t.tree, node => node.props?.['data-page'] === page)[0];
        assert.equal(node.props['data-current-user-id'], 'A'); assert.equal(node.props['data-audit'], hash === 'audit');
      }
    }
    finally {await t.close();}
  }
});

test('invalid, unknown, forbidden and planned domains never mount a fallback business page', async () => {
  for (const hash of ['#not-real', '#dashboard?mode=images', '#screening?mode=constructor', '#screening?mode=images&mode=video', '#flow', '#office', '#big-screen', '#screening?mode=camera']) {
    const t = await app({hash});
    try {assert.deepEqual(pages(t.tree), []); assert.equal(t.env.mediaRequests.length, 0); assert.equal(nodes(t.tree, node => node.props?.['data-feature-state']).length, 1);}
    finally {await t.close();}
  }
  const t = await app({hash:'#administration', user:actor('A', [])});
  try {assert.deepEqual(pages(t.tree), []); assert.equal(t.state.route.state, 'forbidden'); assert.equal(t.state.user.role, '管理员');}
  finally {await t.close();}
});

test('Home refresh prop hides its button and guards programmatic event, default remains compatible', async () => {
  const env = environment(); let application;
  try {
    const {Home} = await loadApp(), tree = {children:[]}; let emitted = 0;
    const props = Vue.reactive({user:actor(), authenticated:true, service:'ready', allowSummaryRefresh:false, onRefreshSummary:() => emitted++});
    let instance; application = renderer.createApp({setup() {return () => Vue.h(Home, {...props, ref:value => {instance = value;}});}}); application.mount(tree); await flush();
    assert.equal(nodes(tree, node => node.type === 'button' && text(node) === '刷新摘要').length, 0);
    instance.$.setupState.refreshSummary(); assert.equal(emitted, 0);
    props.allowSummaryRefresh = true; await flush(); instance.$.setupState.refreshSummary(); assert.equal(emitted, 1);
  } finally {application?.unmount(); env.restore();}
});

test('counts distinguish pending/real zero and retain same-account stale value and timestamp', async () => {
  const first = deferred(); let fail = false;
  const t = await app({handler:path => path === '/api/alerts/counts' ? fail ? Promise.reject(new Error('synthetic failure')) : first.promise : undefined});
  try {
    assert.equal(t.state.countsReady, false); assert.equal(t.state.homeCounts.state, 'not_requested');
    first.resolve({pending:0, confirmed:0, dismissed:0}); await flush();
    assert.equal(t.state.homeCounts.state, 'ready'); assert.equal(t.state.homeCounts.value.pending, 0); assert.equal(t.state.homeCounts.accountId, 'A');
    const time = t.state.homeCounts.receivedAt; fail = true; await t.state.refreshSnapshot();
    assert.equal(t.state.homeCounts.state, 'stale'); assert.equal(t.state.homeCounts.receivedAt, time);
    t.api.connection.auth = 'unknown'; await flush(); assert.equal(t.state.homeCounts.state, 'stale'); assert.equal(t.state.homeCounts.receivedAt, time);
    t.api.unauthorized(); await flush(); assert.equal(t.state.user, null); assert.equal(t.state.countsReady, false); assert.equal(t.state.camera, null);
  } finally {await t.close();}
});

test('legitimate /me A to B with equal permissions clears old private values and replaces one SSE', async () => {
  const t = await app();
  try {
    const old = t.env.events[0]; old.message({counts:{pending:9, confirmed:1, dismissed:0}}); await flush();
    t.api.driver.actor = actor('B'); await t.state.refreshUser(); await flush();
    assert.equal(t.state.user.id, 'B'); assert.equal(t.state.homeCounts.accountId, 'B'); assert.equal(t.state.counts.pending, 0);
    assert.equal(old.closed, true); assert.equal(t.env.events.length, 2); assert.equal(t.env.events.filter(event => !event.closed).length, 1);
    old.message({counts:{pending:999, confirmed:0, dismissed:0}, camera:cameraValue('old')}); old.error(); old.listeners.revoked?.(); await flush();
    assert.equal(t.state.counts.pending, 0); assert.equal(t.state.camera.state, 'offline'); assert.equal(t.api.connection.auth, 'authenticated');
    assert.equal(t.env.events.at(-1).closed, false);
  } finally {await t.close();}
});

test('A snapshot late success/error/finally cannot overwrite B or release B snapshot single-flight', async () => {
  const oldCounts = deferred(), oldCamera = deferred(), newCounts = deferred(); let stage = 'old';
  const t = await app({handler:path => path === '/api/alerts/counts' ? stage === 'old' ? oldCounts.promise : newCounts.promise
    : path === '/api/camera' && stage === 'old' ? oldCamera.promise : undefined});
  try {
    stage = 'new'; t.api.driver.actor = actor('B'); const login = t.state.login(); await flush();
    const before = t.api.driver.calls.filter(call => call.path === '/api/alerts/counts').length;
    oldCamera.resolve(cameraValue('old')); oldCounts.reject(new Error('late A failure')); await flush();
    const shared = t.state.refreshSnapshot(); await flush(); assert.equal(t.api.driver.calls.filter(call => call.path === '/api/alerts/counts').length, before);
    assert.equal(t.state.user.id, 'B'); assert.equal(t.state.camera.state, 'offline'); assert.equal(t.state.homeCounts.state, 'not_requested');
    newCounts.resolve({pending:2, confirmed:0, dismissed:0}); await Promise.all([login, shared]); await flush();
    assert.equal(t.state.homeCounts.accountId, 'B'); assert.equal(t.state.counts.pending, 2);
  } finally {await t.close();}
});

test('abandoned /me late success and finally do not replace a new actor or unlock its pending validation', async () => {
  const old = deferred(), current = deferred(); let hold = '';
  const t = await app({handler:path => path === '/api/me' && hold ? (hold === 'old' ? old.promise : current.promise) : undefined});
  try {
    hold = 'old'; const oldRead = t.state.refreshUser(); await flush();
    t.api.driver.actor = actor('B'); await t.state.login(); hold = 'new'; t.api.connection.revalidating = true;
    const newRead = t.state.refreshUser(); await flush(); const before = t.api.driver.calls.length;
    old.resolve(actor('A')); await oldRead; await flush(); assert.equal(t.state.user.id, 'B'); assert.equal(t.api.connection.revalidating, true);
    const shared = t.state.refreshUser(); await flush(); assert.equal(t.api.driver.calls.length, before);
    current.resolve(actor('B')); await Promise.all([newRead, shared]); await flush(); assert.equal(t.api.connection.revalidating, false); assert.equal(t.state.user.id, 'B');
  } finally {await t.close();}
});

test('old /me denial cannot close or deauthenticate a new login', async () => {
  const old = deferred(); let hold = false;
  const t = await app({handler:path => path === '/api/me' && hold ? old.promise : undefined});
  try {
    hold = true; const read = t.state.refreshUser(); await flush(); t.api.driver.actor = actor('B'); await t.state.login();
    old.reject(new t.api.ApiError(401, 'old denial')); await read; await flush();
    assert.equal(t.state.user.id, 'B'); assert.equal(t.api.connection.auth, 'authenticated'); assert.equal(t.env.events.at(-1).closed, false);
  } finally {await t.close();}
});

test('permission removal unmounts old deep-link page and clears private summary without fallback', async () => {
  const t = await app({hash:'#alerts'});
  try {
    t.api.driver.actor = actor('A', ['subjects.read']); await t.state.refreshUser(); await flush();
    assert.equal(t.state.route.state, 'forbidden'); assert.deepEqual(pages(t.tree), []); assert.equal(t.state.countsReady, false);
    assert.equal(t.state.homeCounts.state, 'forbidden'); assert.equal(t.env.events.filter(event => !event.closed).length, 0);
    assert.equal(t.env.sockets.length, 0);
  } finally {await t.close();}
});

test('active capture Home cancel is inert: no stop/start, no business generation and no new GET', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); const stream = t.env.streams[0], generation = t.api.connection.generation, calls = t.api.driver.calls.length;
    const id = await returnHome(t); assert.equal(t.state.page, 'dashboard');
    const cancel = nodes(t.tree, node => node.type === 'button' && text(node) === '取消，保留采集')[0];
    cancel.props.onClick(); await flush();
    assert.equal(t.state.page, 'dashboard'); assert.equal(stream.track.stopped, 0); assert.equal(t.state.control.active.value, true);
    assert.equal(t.env.mediaRequests.length, 1); assert.equal(t.api.connection.generation, generation); assert.equal(t.api.driver.calls.length, calls);
    assert.equal(dialog(t.tree).length, 0);
  } finally {await t.close();}
});

test('confirmed stop consumes one intent before committing Home; repeat confirmation has no effect', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); const id = await returnHome(t), generation = t.api.connection.generation;
    const confirm = nodes(t.tree, node => node.type === 'button' && text(node) === '停止采集并返回')[0];
    confirm.props.onClick(); t.state.confirmNavigation(id); await flush();
    assert.equal(t.state.page, 'home'); assert.equal(t.state.control.active.value, false); assert.equal(t.env.streams[0].track.stopped, 1);
    assert.equal(t.env.sockets.length, 1); assert.equal(t.env.sockets[0].readyState, 3); assert.equal(t.api.connection.generation, generation);
    assert.equal(t.env.timers.size, 1, 'only original App clock remains');
  } finally {await t.close();}
});

test('opening capture cancel does not alter pending authorization; later confirm stops late grant', async () => {
  const grant = deferred(); const t = await app({hash:'#dashboard'});
  try {
    t.env.devices.getUserMedia = () => grant.promise; const starting = t.state.control.start(); await flush(); assert.equal(t.state.control.opening.value, true);
    const before = t.api.driver.calls.length, generation = t.api.connection.generation, first = await returnHome(t);
    t.state.cancelNavigation(first); await flush(); assert.equal(t.state.control.opening.value, true); assert.equal(t.api.connection.generation, generation); assert.equal(t.api.driver.calls.length, before);
    const second = await returnHome(t); t.state.confirmNavigation(second); await flush();
    const stream = t.env.media(); grant.resolve(stream); await starting; await flush();
    assert.equal(stream.track.stopped, 1); assert.equal(t.state.page, 'home'); assert.equal(t.env.sockets.length, 0); assert.equal(t.state.control.active.value, false);
  } finally {await t.close();}
});

test('auth loss invalidates navigation and pending media authorization; old confirm cannot revive it', async () => {
  const grant = deferred(), t = await app({hash:'#dashboard'});
  try {
    t.env.devices.getUserMedia = () => grant.promise; const starting = t.state.control.start(); await flush(); const id = await returnHome(t);
    t.api.unauthorized(); await flush();
    assert.match(t.state.navState.notice, /会话、权限或采集已变化/);
    t.state.confirmNavigation(id);
    const stream = t.env.media(); grant.resolve(stream); await starting; await flush();
    assert.equal(t.state.user, null); assert.equal(t.state.navState.pending, null); assert.equal(t.state.navState.accepted.hash, '#dashboard');
    assert.equal(stream.track.stopped, 1); assert.equal(t.env.sockets.length, 0);
  } finally {await t.close();}
});

test('a new navigation or new capture invalidates a stale confirmation without stopping the new activity', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); const first = await returnHome(t); t.state.navigate('records'); await flush(); t.state.confirmNavigation(first);
    assert.equal(t.state.page, 'records'); assert.equal(t.env.streams[0].track.stopped, 0);
    const second = await returnHome(t); t.state.control.stop(); await startCapture(t); t.state.confirmNavigation(second); await flush();
    assert.equal(t.state.page, 'records'); assert.equal(t.env.streams[1].track.stopped, 0); assert.equal(t.state.control.active.value, true);
  } finally {await t.close();}
});

test('known Back restores exact cursor before dialog, cancel deduplicates pop/hash with no capture effects', async () => {
  const t = await app();
  try {
    t.state.navigate('dashboard'); await flush(); await startCapture(t); const before = t.api.driver.calls.length, generation = t.api.connection.generation;
    t.env.history.go(-1); await t.env.historyStep(); assert.equal(t.state.page, 'dashboard'); assert.equal(dialog(t.tree).length, 0);
    await t.env.historyStep(); assert.equal(dialog(t.tree).length, 1); const id = t.state.navState.pending.id;
    t.state.cancelNavigation(id); await t.env.drainHistory(); assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.state.page, 'dashboard');
    assert.deepEqual(t.env.historyCalls.filter(call => call[0] === 'go'), [['go', -1], ['go', 1]]);
    assert.equal(t.env.streams[0].track.stopped, 0); assert.equal(t.api.connection.generation, generation); assert.equal(t.api.driver.calls.length, before);
  } finally {await t.close();}
});

test('known Back confirm has a single replay permit and Forward still visits its original entry', async () => {
  const t = await app();
  try {
    t.state.navigate('dashboard'); await flush(); await startCapture(t); t.env.history.go(-1); await t.env.drainHistory();
    const id = t.state.navState.pending.id; t.state.confirmNavigation(id); t.state.confirmNavigation(id); await t.env.drainHistory();
    assert.equal(t.state.page, 'home'); assert.equal(t.env.history.length, 2); assert.equal(t.env.streams[0].track.stopped, 1);
    assert.deepEqual(t.env.historyCalls.filter(call => call[0] === 'go'), [['go', -1], ['go', 1], ['go', -1]]);
    t.env.history.go(1); await t.env.drainHistory(); assert.equal(t.state.page, 'dashboard'); assert.equal(t.env.mediaRequests.length, 1);
  } finally {await t.close();}
});

test('unknown history cancel replaces accepted URL without guessed deltas or new push loop', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); await t.env.unknownHash('#home'); const id = t.state.navState.pending.id, length = t.env.history.length;
    t.state.cancelNavigation(id); await flush();
    assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.env.history.length, length); assert.equal(t.state.page, 'dashboard');
    assert.equal(t.env.historyCalls.filter(call => call[0] === 'go' || call[0] === 'push').length, 0); assert.equal(t.env.streams[0].track.stopped, 0);
  } finally {await t.close();}
});

test('new capture during an in-flight replay invalidates permit and restores accepted page', async () => {
  const t = await app();
  try {
    t.state.navigate('dashboard'); await flush(); await startCapture(t); t.env.history.go(-1); await t.env.drainHistory();
    t.state.confirmNavigation(t.state.navState.pending.id); assert.equal(t.env.travel.length, 1);
    await startCapture(t); await t.env.drainHistory();
    assert.equal(t.state.page, 'dashboard'); assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.env.streams[1].track.stopped, 0);
    assert.equal(t.state.control.active.value, true); assert.equal(t.state.navState.pending, null);
  } finally {await t.close();}
});

test('new intent during history restoration supersedes Home without a stale prompt', async () => {
  const t = await app();
  try {
    t.state.navigate('dashboard'); await flush(); await startCapture(t); t.env.history.go(-1); await t.env.historyStep();
    t.state.navigate('records'); await t.env.drainHistory();
    assert.equal(t.state.page, 'records'); assert.equal(dialog(t.tree).length, 0); assert.equal(t.env.streams[0].track.stopped, 0);
  } finally {await t.close();}
});

test('empty and bare hash aliases use the same Home capture guard rather than bypassing it', async () => {
  for (const hash of ['', '#']) {
    const t = await app({hash:'#dashboard'});
    try {
      await startCapture(t); await t.env.unknownHash(hash);
      assert.equal(t.state.page, 'dashboard'); assert.equal(dialog(t.tree).length, 1);
      t.state.cancelNavigation(t.state.navState.pending.id); await flush();
      assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.env.streams[0].track.stopped, 0);
    } finally {await t.close();}
  }
});

test('late A counts success cannot turn B unknown summary into ready or expose A numbers', async () => {
  const old = deferred(); let held = true;
  const t = await app({handler:path => path === '/api/alerts/counts' ? held ? old.promise : Promise.reject(new Error('B unavailable')) : undefined});
  try {
    held = false; t.api.driver.actor = actor('B'); await t.state.login();
    old.resolve({pending:999, confirmed:88, dismissed:77}); await flush();
    assert.equal(t.state.user.id, 'B'); assert.equal(t.state.homeCounts.state, 'unknown'); assert.equal(t.state.countsReady, false); assert.equal(t.state.counts.pending, 0);
  } finally {await t.close();}
});

test('malformed counts never become ready; a current /me denial clears private fields and capture intent', async () => {
  let deny = false;
  const t = await app({hash:'#dashboard', handler:path => path === '/api/alerts/counts' ? {pending:0.5, confirmed:0, dismissed:0}
    : path === '/api/me' && deny ? Promise.reject(Object.assign(new Error('denied'), {status:403})) : undefined});
  try {
    assert.equal(t.state.homeCounts.state, 'unknown'); assert.equal(t.state.countsReady, false);
    await startCapture(t); await returnHome(t); deny = true;
    // Use the App's error class so this is a real current forbidden path, not an arbitrary transport error.
    const handler = t.api.driver.handler;
    t.api.driver.handler = (path, options) => path === '/api/me' ? Promise.reject(new t.api.ApiError(403, 'denied')) : handler(path, options);
    await t.state.refreshUser(); await flush();
    assert.equal(t.state.user.id, 'A'); assert.equal(t.api.connection.auth, 'forbidden'); assert.equal(t.state.camera, null);
    assert.equal(t.state.countsReady, false); assert.equal(t.state.navState.pending, null); assert.equal(t.env.streams[0].track.stopped, 1);
  } finally {await t.close();}
});

test('failed history adapter falls back to one replace without guessing another traversal', async () => {
  const t = await app();
  try {
    t.state.navigate('dashboard'); await flush(); await startCapture(t);
    t.env.history.go(-1); const original = t.env.history.go; t.env.history.go = () => {throw new Error('synthetic history rejection');};
    await t.env.historyStep(); await flush();
    assert.equal(t.state.page, 'dashboard'); assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.env.travel.length, 0);
    assert.match(t.state.navState.notice, /历史位置/); assert.equal(t.env.streams[0].track.stopped, 0); t.env.history.go = original;
  } finally {await t.close();}
});

test('denied URL writes mark history unknown instead of inventing a cursor for the next traversal', async () => {
  const t = await app();
  try {
    t.env.history.pushState = () => {throw new Error('synthetic write rejection');};
    t.state.navigate('dashboard'); await flush();
    assert.equal(t.state.page, 'dashboard'); assert.equal(t.state.navState.accepted.position, null);
    await startCapture(t); await t.env.unknownHash('#home'); t.state.cancelNavigation(t.state.navState.pending.id); await flush();
    assert.equal(t.env.location.hash, '#dashboard'); assert.equal(t.env.historyCalls.filter(call => call[0] === 'go').length, 0);
  } finally {await t.close();}
});

test('stop failure is readable and does not commit Home or leave a consumed confirmation busy', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); const id = await returnHome(t), stop = t.state.control.stop;
    t.state.control.stop = () => {throw new Error('synthetic stop failure');}; t.state.confirmNavigation(id); await flush();
    assert.equal(t.state.page, 'dashboard'); assert.equal(t.state.navigationBusy, false); assert.match(t.state.navState.notice, /未能确认采集已停止/);
    assert.equal(t.env.streams[0].track.stopped, 0); t.state.control.stop = stop;
  } finally {await t.close();}
});

test('401 during revalidation clears the local identity and revalidation flag without late revival', async () => {
  const late = deferred(); let hold = false;
  const t = await app({handler:path => path === '/api/me' && hold ? late.promise : undefined});
  try {
    hold = true; t.api.connection.revalidating = true; const pending = t.state.refreshUser(); await flush();
    t.api.unauthorized(); await flush(); assert.equal(t.state.user, null); assert.equal(t.api.connection.revalidating, false);
    late.resolve(actor()); await pending; await flush(); assert.equal(t.state.user, null); assert.equal(t.api.connection.auth, 'anonymous');
  } finally {await t.close();}
});

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {status, headers:{'Content-Type':'application/json'}});
async function realApiApp(handler) {
  const env = environment(); let mounted, closed = false;
  try {
    const loaded = await loadApp(source('src/api.ts')), calls = [];
    globalThis.fetch = async (path, options = {}) => {
      calls.push({path:String(path), options});
      const value = handler?.(String(path), options); if (value !== undefined) return value;
      if (path === '/_service/status') return jsonResponse(ready());
      if (path === '/api/me') return jsonResponse({detail:'synthetic anonymous session'}, 401);
      if (path === '/api/login') return jsonResponse(actor());
      if (path === '/api/logout') return new Response(null, {status:204});
      if (path === '/api/camera') return jsonResponse(cameraValue());
      if (path === '/api/alerts/counts') return jsonResponse({pending:0, confirmed:0, dismissed:0});
      throw new Error('Unexpected real-api synthetic request ' + path);
    };
    const tree = {children:[]}, application = renderer.createApp(loaded.App), vm = application.mount(tree);
    mounted = {state:vm.$.setupState, tree, unmount:() => application.unmount()}; await flush();
    assert.equal(loaded.api.connection.auth, 'anonymous'); assert.equal(mounted.state.user, null);
    return {...loaded, ...mounted, env, calls, async close() {if (closed) return; closed = true; mounted.unmount(); await flush(); env.restore();}};
  } catch (error) {mounted?.unmount(); env.restore(); throw error;}
}

test('real-api snapshot 401 retires the successful login attempt instead of disabling login forever', async () => {
  const snapshot = deferred();
  const t = await realApiApp(path => path === '/api/alerts/counts' ? snapshot.promise : undefined);
  try {
    t.state.username = 'synthetic-A'; t.state.password = 'synthetic-first-input';
    const login = t.state.login(); await flush();
    assert.equal(t.state.user.id, 'A'); assert.equal(t.state.signingIn, true);
    assert.ok(t.calls.some(call => call.path === '/api/alerts/counts'));
    snapshot.resolve(jsonResponse({detail:'synthetic expired session'}, 401)); await login; await flush();
    assert.equal(t.api.connection.auth, 'anonymous'); assert.equal(t.state.user, null);
    assert.equal(t.state.signingIn, false); assert.equal(t.state.password, '');
    const submit = nodes(t.tree, node => node.type === 'button' && /login-submit/.test(node.props?.class ?? ''))[0];
    assert.equal(submit.props.disabled, false);
  } finally {snapshot.resolve(jsonResponse({}, 401)); await t.close();}
});

test('real-api old login finally cannot clear a new attempt started by the public 401 callback', async () => {
  const snapshot = deferred(), secondResponse = deferred(); let posts = 0, secondLogin, retired;
  const t = await realApiApp(path => path === '/api/alerts/counts' && posts === 1 ? snapshot.promise
    : path === '/api/login' ? ++posts === 1 ? jsonResponse(actor('A')) : secondResponse.promise : undefined);
  const remove = t.api.onUnauthorized(() => {
    retired = {busy:t.state.signingIn, password:t.state.password};
    t.state.username = 'synthetic-B'; t.state.password = 'synthetic-second-input'; secondLogin = t.state.login();
  });
  try {
    t.state.password = 'synthetic-first-input'; const firstLogin = t.state.login(); await flush();
    snapshot.resolve(jsonResponse({detail:'synthetic expired session'}, 401)); await firstLogin; await flush();
    assert.deepEqual(retired, {busy:false, password:''}); assert.equal(posts, 2);
    assert.equal(t.state.signingIn, true); assert.equal(t.state.password, 'synthetic-second-input'); assert.equal(t.state.user, null);
    secondResponse.resolve(jsonResponse(actor('B'))); await secondLogin; await flush();
    assert.equal(t.state.user.id, 'B'); assert.equal(t.state.signingIn, false); assert.equal(t.state.password, '');
    assert.equal(t.api.connection.auth, 'authenticated'); assert.equal(t.env.events.filter(event => !event.closed).length, 1);
  } finally {remove(); secondResponse.resolve(jsonResponse(actor('B'))); snapshot.resolve(jsonResponse({}, 401)); await secondLogin; await t.close();}
});

test('real-api repeated snapshot invalidations retire only their own attempts and preserve the third login', async () => {
  const firstSnapshot = deferred(), secondSnapshot = deferred(), thirdResponse = deferred();
  let posts = 0; const restarts = [], observed = [];
  const t = await realApiApp(path => path === '/api/login' ? ++posts < 3 ? jsonResponse(actor(String(posts))) : thirdResponse.promise
    : path === '/api/alerts/counts' && posts < 3 ? (posts === 1 ? firstSnapshot.promise : secondSnapshot.promise) : undefined);
  const remove = t.api.onUnauthorized(() => {
    observed.push({busy:t.state.signingIn, password:t.state.password});
    t.state.password = 'synthetic-retry-' + posts; restarts.push(t.state.login());
  });
  try {
    t.state.password = 'synthetic-original'; const first = t.state.login(); await flush();
    // Older settlePageReads may still be waiting on the newer snapshot; drive both 401s before awaiting old logins.
    firstSnapshot.resolve(jsonResponse({detail:'first expiry'}, 401)); await flush(); assert.equal(posts, 2);
    secondSnapshot.resolve(jsonResponse({detail:'second expiry'}, 401)); await flush();
    assert.equal(posts, 3, JSON.stringify({auth:t.api.connection.auth, user:t.state.user?.id, busy:t.state.signingIn,
      error:t.state.loginError, observed, requests:t.calls.map(call => call.path)}));
    await Promise.all([first, restarts[0]]); assert.deepEqual(observed, [{busy:false, password:''}, {busy:false, password:''}]);
    assert.equal(t.state.signingIn, true); assert.equal(t.state.password, 'synthetic-retry-2'); assert.equal(t.state.user, null);
    thirdResponse.resolve(jsonResponse(actor('C'))); await restarts[1]; await flush();
    assert.equal(t.state.user.id, 'C'); assert.equal(t.state.signingIn, false); assert.equal(t.state.password, '');
  } finally {
    remove(); firstSnapshot.resolve(jsonResponse({}, 401)); secondSnapshot.resolve(jsonResponse({}, 401)); thirdResponse.resolve(jsonResponse(actor('C')));
    await Promise.allSettled(restarts); await t.close();
  }
});

test('real-api logout and dispose retire pending login requests; late success or failure cannot mutate a newer attempt', async () => {
  for (const settlement of ['success', 'failure']) {
    const firstResponse = deferred(), secondResponse = deferred(); let posts = 0;
    const t = await realApiApp(path => path === '/api/login' ? ++posts === 1 ? firstResponse.promise : secondResponse.promise : undefined);
    try {
      t.state.password = 'synthetic-old'; const first = t.state.login(); await flush();
      const firstRequest = t.calls.find(call => call.path === '/api/login');
      await t.state.logout(); assert.equal(t.state.signingIn, false); assert.equal(t.state.password, '');
      assert.equal(firstRequest.options.signal.aborted, true);
      t.state.password = 'synthetic-new'; const second = t.state.login(); await flush(); assert.equal(posts, 2);
      settlement === 'success' ? firstResponse.resolve(jsonResponse(actor('A'))) : firstResponse.reject(new Error('synthetic late network failure'));
      await first; await flush(); assert.equal(t.state.user, null); assert.equal(t.state.signingIn, true); assert.equal(t.state.password, 'synthetic-new');
      const secondRequest = t.calls.filter(call => call.path === '/api/login')[1]; await t.close();
      assert.equal(secondRequest.options.signal.aborted, true); assert.equal(t.state.signingIn, false); assert.equal(t.state.password, '');
      secondResponse.resolve(jsonResponse(actor('B'))); await second; await flush(); assert.equal(t.state.user, null);
    } finally {firstResponse.resolve(jsonResponse(actor('A'))); secondResponse.resolve(jsonResponse(actor('B'))); await t.close();}
  }
});

function renderedDialogHandlers(tree) {
  const confirm = nodes(tree, node => node.type === 'button' && text(node) === '停止采集并返回')[0];
  const cancel = nodes(tree, node => node.type === 'button' && text(node) === '取消，保留采集')[0];
  assert.ok(confirm && cancel, 'read handlers from the actual compiled App template');
  return {confirm, cancel, confirmClick:confirm.props.onClick, cancelClick:cancel.props.onClick};
}

test('rendered dialog retired by permission revocation rejects both retained DOM callbacks without null access', async () => {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); await returnHome(t); const old = renderedDialogHandlers(t.tree);
    t.api.driver.actor = actor('A', []); t.env.events[0].listeners.revoked(); await flush();
    assert.equal(t.state.navState.pending, null); assert.equal(t.state.route.state, 'forbidden');
    assert.equal(nodes(t.tree, node => node === old.confirm || node === old.cancel).length, 0, 'the old DOM nodes were unmounted');
    const before = {generation:t.api.connection.generation, calls:t.api.driver.calls.length,
      stops:t.env.streams[0].track.stopped, sockets:t.env.sockets.length, accepted:t.state.navState.accepted.hash};
    assert.doesNotThrow(() => old.confirmClick(new Event('click')));
    assert.doesNotThrow(() => old.cancelClick(new Event('click')));
    await flush();
    assert.deepEqual({generation:t.api.connection.generation, calls:t.api.driver.calls.length,
      stops:t.env.streams[0].track.stopped, sockets:t.env.sockets.length, accepted:t.state.navState.accepted.hash}, before);
    assert.equal(t.state.control.active.value, false); assert.equal(dialog(t.tree).length, 0);
  } finally {await t.close();}
});

async function rejectRetainedDialogAWhileBIsPending(action) {
  const t = await app({hash:'#dashboard'});
  try {
    await startCapture(t); const idA = await returnHome(t), old = renderedDialogHandlers(t.tree);
    old.cancelClick(new Event('click')); await flush(); assert.equal(t.state.navState.pending, null);
    const idB = await returnHome(t); assert.notEqual(idA, idB);
    const current = renderedDialogHandlers(t.tree); assert.notEqual(current.confirm, old.confirm);
    const before = {generation:t.api.connection.generation, calls:t.api.driver.calls.length,
      stops:t.env.streams[0].track.stopped, sockets:t.env.sockets.length, sequence:t.state.navState.sequence};
    assert.doesNotThrow(() => old[action + 'Click'](new Event('click'))); await flush();
    assert.equal(t.state.navState.pending?.id, idB, 'A must not read the dynamic B.id or consume B');
    assert.equal(t.state.navState.pending.phase, 'prompt'); assert.equal(dialog(t.tree).length, 1);
    assert.equal(t.state.page, 'dashboard'); assert.equal(t.state.control.active.value, true);
    assert.deepEqual({generation:t.api.connection.generation, calls:t.api.driver.calls.length,
      stops:t.env.streams[0].track.stopped, sockets:t.env.sockets.length, sequence:t.state.navState.sequence}, before);
    current.confirmClick(new Event('click')); await flush();
    assert.equal(t.state.page, 'home'); assert.equal(t.state.navState.pending, null);
    assert.equal(t.env.streams[0].track.stopped, before.stops + 1, 'only B own confirmation stops capture once');
  } finally {await t.close();}
}

test('rendered dialog A confirm callback cannot confirm the newer pending dialog B', async () => {
  await rejectRetainedDialogAWhileBIsPending('confirm');
});

test('rendered dialog A cancel callback cannot dismiss the newer pending dialog B', async () => {
  await rejectRetainedDialogAWhileBIsPending('cancel');
});
