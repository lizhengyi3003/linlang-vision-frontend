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
const permissions = ['screening.read'];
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

function environment(hash = '') {
  const descriptors = new Map(), streams = [], events = [], sockets = [], mediaRequests = [], timers = new Map();
  let timerID = 0, historyIndex = 0;
  const install = (key, value) => {descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, {value, configurable:true, writable:true});};
  const location = {hash, protocol:'https:', host:'synthetic.invalid'};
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
  return {api, App:await component('App'), Home:await component('Home'), History:await component('ScreeningHistory'), routeState:await import(imports['./screeningRouteState']), navigation:await import(imports['./homeNavigation'])};
}
async function app({hash = '', user = actor(), handler} = {}) {
  const env = environment(hash); let mounted;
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
const elements = (tree, name) => nodes(tree, node => node.props?.['aria-label'] === name);
function button(tree, label) {
  const node = nodes(tree, node => node.type === 'button' && text(node) === label)[0];
  assert.ok(node, 'Missing button ' + label); return node;
}
function click(node) {for (const handler of [node.props.onClick].flat()) handler?.({});}
const modeButton = (tree, label) => button(elements(tree, '筛查页面')[0], label);
const privateMarkers = tree => nodes(tree, node => node.props?.['data-history-task'] || node.props?.['data-result-id'] || node.props?.['data-count'] || Object.hasOwn(node.props ?? {}, 'data-history-total'));
const currentPaths = t => t.api.driver.calls.map(call => call.path);

test('actual Home offers three screening modes and history without claiming backend capability is ready', async () => {
  const t = await app();
  try {
    for (const id of ['screening-images', 'screening-video', 'screening-camera', 'screening-history']) {
      const card = nodes(t.tree, node => node.props?.['data-entry'] === id)[0];
      assert.ok(card, 'reachable Home card ' + id);
      assert.equal(button(card, '进入').props.disabled, false);
    }
    assert.match(text(t.tree), /任务服务尚未接入|记录服务尚未接入/);
    assert.deepEqual(currentPaths(t), ['/_service/status', '/api/me']);
    const card = nodes(t.tree, node => node.props?.['data-entry'] === 'screening-video')[0];
    click(button(card, '进入')); await flush();
    assert.equal(t.state.page, 'screening'); assert.match(text(t.tree), /视频抽帧筛查/);
    assert.equal(elements(t.tree, '筛查任务进度').length, 1);
  } finally {await t.close();}
});

test('all three direct mode routes mount real progress/results with unavailable state, no made-up tasks or requests', async () => {
  for (const [mode, title] of [['images','静态图片筛查'], ['video','视频抽帧筛查'], ['camera','网络摄像来源筛查']]) {
    const t = await app({hash:'#screening?mode=' + mode});
    try {
      assert.equal(t.state.page, 'screening'); assert.match(text(t.tree), new RegExp(title));
      assert.equal(elements(t.tree, '筛查任务进度')[0].props['data-view-state'], 'unavailable');
      assert.equal(elements(t.tree, '筛查结果')[0].props['data-view-state'], 'unavailable');
      assert.match(text(t.tree), /服务尚未接入/); assert.match(text(t.tree), /不能开始筛查/);
      assert.equal(privateMarkers(t.tree).length, 0);
      assert.equal(nodes(t.tree, node => node.type === 'button' && /开始任务|请求取消任务|上传/.test(text(node))).length, 0);
      assert.deepEqual(currentPaths(t), ['/_service/status', '/api/me']);
      assert.equal(t.env.mediaRequests.length, 0); assert.equal(t.env.sockets.length, 0); assert.equal(t.env.events.length, 0);
    } finally {await t.close();}
  }
});

test('history and detail deep links mount their real unavailable branches without claiming empty history', async () => {
  for (const hash of ['#screening-history', '#screening-history?task=task-fixture_12']) {
    const t = await app({hash});
    try {
      assert.equal(t.state.page, 'screening-history'); assert.match(text(t.tree), /不能确认历史是否为空/);
      const detail = hash.includes('?');
      assert.equal(elements(t.tree, detail ? '筛查任务详情' : '筛查任务历史').length, 1);
      const node = elements(t.tree, detail ? '筛查任务详情' : '筛查任务历史')[0];
      assert.equal(node.props[detail ? 'data-detail-state' : 'data-history-state'], 'unavailable');
      assert.equal(elements(t.tree, detail ? '筛查任务历史' : '筛查任务详情').length, 0);
      assert.doesNotMatch(text(t.tree), /本次成功分页暂无任务|已确认总量：0/);
      assert.equal(privateMarkers(t.tree).length, 0); assert.deepEqual(currentPaths(t), ['/_service/status','/api/me']);
    } finally {await t.close();}
  }
});

test('missing business permission shows forbidden inside reachable display shell; admin label grants nothing', async () => {
  const t = await app({hash:'#screening?mode=images', user:actor('A', [])});
  try {
    assert.equal(t.state.page, 'screening'); assert.equal(t.state.user.role, '管理员');
    assert.equal(elements(t.tree, '筛查任务进度')[0].props['data-view-state'], 'forbidden');
    assert.equal(elements(t.tree, '筛查结果')[0].props['data-view-state'], 'forbidden');
    assert.equal(privateMarkers(t.tree).length, 0); assert.deepEqual(currentPaths(t), ['/_service/status','/api/me']);
  } finally {await t.close();}
});

test('explicit mode/history navigation adds no business GET, write, events, devices or task restoration', async () => {
  const t = await app({hash:'#screening?mode=images'});
  try {
    const before=currentPaths(t);
    click(modeButton(t.tree, '视频抽帧')); await flush(); assert.equal(t.state.screeningState.mode, 'video');
    click(modeButton(t.tree, '网络摄像来源')); await flush(); assert.equal(t.state.screeningState.mode, 'camera');
    click(modeButton(t.tree, '筛查历史')); await flush(); assert.equal(t.state.page, 'screening-history');
    assert.equal(elements(t.tree, '筛查任务历史').length, 1);
    assert.deepEqual(currentPaths(t), before); assert.equal(t.env.mediaRequests.length, 0);
    assert.equal(t.env.sockets.length, 0); assert.equal(t.env.events.length, 0);
  } finally {await t.close();}
});

test('retained mode handler from page A cannot select a mode after later accepted page B', async () => {
  const t = await app({hash:'#screening?mode=images'});
  try {
    const old = modeButton(t.tree, '视频抽帧');
    click(modeButton(t.tree, '筛查历史')); await flush();
    const key=t.state.screeningState.key, generation=t.api.connection.generation, before=currentPaths(t);
    click(old); await flush();
    assert.equal(t.state.page, 'screening-history'); assert.equal(t.state.screeningState.key, key);
    assert.equal(t.api.connection.generation, generation); assert.deepEqual(currentPaths(t), before);
  } finally {await t.close();}
});

test('same-permission account change retires old route callbacks and has no old private task projection', async () => {
  const t = await app({hash:'#screening-history?task=unread-A'});
  try {
    const old = modeButton(t.tree, '视频抽帧'), oldKey=t.state.screeningState.key;
    t.api.driver.actor=actor('B'); await t.state.refreshUser(); await flush();
    assert.equal(t.state.user.id, 'B'); assert.notEqual(t.state.screeningState.key, oldKey);
    const before=currentPaths(t); click(old); await flush();
    assert.equal(t.state.page, 'screening-history'); assert.equal(t.state.screeningState.context.accountId, 'B');
    assert.equal(privateMarkers(t.tree).length, 0); assert.deepEqual(currentPaths(t), before);
    assert.equal('value' in t.state.screeningState.detail, false);
  } finally {await t.close();}
});

test('revoked read permission cannot retain private data or consume previously rendered mode intent', async () => {
  const t=await app({hash:'#screening?mode=images'});
  try {
    const old=modeButton(t.tree,'视频抽帧'); t.api.driver.actor=actor('A',[]);
    await t.state.refreshUser(); await flush(); click(old); await flush();
    assert.equal(t.state.screeningState.mode,'images');
    assert.equal(elements(t.tree,'筛查任务进度')[0].props['data-view-state'],'forbidden');
    assert.equal(privateMarkers(t.tree).length,0);
  } finally {await t.close();}
});

test('401 reset and local logout unmount the shell and reject its retained route buttons', async () => {
  for (const reason of ['401','logout']) {
    const t=await app({hash:'#screening?mode=images'});
    try {
      const old=modeButton(t.tree,'视频抽帧');
      if(reason==='401') t.api.unauthorized(); else await t.state.logout();
      await flush(); const hash=t.state.navState.accepted.hash, before=currentPaths(t);
      click(old); await flush();
      assert.equal(t.state.user,null); assert.equal(elements(t.tree,'智能筛查工作区').length,0);
      assert.equal(t.state.navState.accepted.hash,hash); assert.deepEqual(currentPaths(t),before);
      assert.equal('value' in t.state.screeningState.progress,false); assert.equal('value' in t.state.screeningState.history,false);
    } finally {await t.close();}
  }
});

test('service unknown/loading/offline and revalidation never manufacture a ready snapshot or restore tasks', async () => {
  const t=await app({hash:'#screening?mode=images'});
  try {
    for(const [phase, revalidating, expected] of [['unknown',false,'unknown'],['checking',false,'loading'],['offline',false,'unavailable'],['ready',true,'loading']]) {
      t.api.connection.phase=phase; t.api.connection.revalidating=revalidating; await flush();
      assert.equal(t.state.screeningState.progress.state,expected);
      assert.equal('value' in t.state.screeningState.progress,false); assert.equal('value' in t.state.screeningState.history,false);
      assert.equal(privateMarkers(t.tree).length,0);
    }
    assert.equal(t.env.mediaRequests.length,0); assert.equal(t.env.sockets.length,0);
    assert.equal(currentPaths(t).some(path=>path.startsWith('/api/screening')),false);
  } finally {await t.close();}
});

test('history detail accepts a single stable ID only and invalid source-like/query parameters mount no private detail', async () => {
  for(const hash of ['#screening-history?task=', '#screening-history?task=https%3A%2F%2Fhost%2Fprivate',
    '#screening-history?task=A&task=B','#screening-history?task=A&url=x','#screening-history?task=..','#screening-history?task=%ZZ']) {
    const t=await app({hash});
    try {
      assert.equal(t.state.route.ok,false); assert.equal(elements(t.tree,'筛查任务详情').length,0);
      assert.equal(elements(t.tree,'智能筛查工作区').length,0); assert.equal(privateMarkers(t.tree).length,0);
      assert.deepEqual(currentPaths(t),['/_service/status','/api/me']);
    } finally {await t.close();}
  }
});

test('successful empty historical page can only appear from an explicit authorized consistent fixture, never App fallback', async () => {
  const env=environment(); let application;
  try {
    const {History}=await loadApp(), tree={children:[]};
    const props={context:{accountId:'fixture',authEpoch:'1',viewGeneration:'1',verified:true,permissions:['screening.read'],service:'ready'},
      query:{filterKey:'fixture-history',cursor:null},view:{state:'ready',scope:{accountId:'fixture',authEpoch:'1',viewGeneration:'1'},receivedAt:null,
        value:{snapshot:{id:'fixture-snapshot',sequence:'1',consistent:true,filterKey:'fixture-history',cursor:null},filterDisplay:'synthetic-only',items:[],total:0,hasMore:false,nextCursor:null}}};
    application=renderer.createApp(History,props); application.mount(tree); await flush();
    assert.match(text(tree),/本次成功分页暂无任务/); assert.match(text(tree),/已确认总量：0/);
    assert.equal(env.mediaRequests.length,0); assert.equal(env.sockets.length,0); assert.equal(env.events.length,0);
  } finally {application?.unmount(); env.restore();}
  const t=await app({hash:'#screening-history'});
  try {assert.doesNotMatch(text(t.tree),/本次成功分页暂无任务|已确认总量：0/);} finally {await t.close();}
});

test('unknown-position hash traversal remains local and never turns prior unavailable route into a restored task', async () => {
  const t=await app({hash:'#screening?mode=images'});
  try {
    click(modeButton(t.tree,'筛查历史')); await flush();
    // Browser traversal fixture has no trusted marker; normal bounded replace fallback applies.
    await t.env.unknownHash('#screening?mode=video');
    assert.equal(t.state.screeningState.mode,'video'); assert.equal('value' in t.state.screeningState.progress,false);
    await t.env.unknownHash('#screening-history?task=unread-task');
    assert.equal(t.state.screeningState.detailId,'unread-task'); assert.equal('value' in t.state.screeningState.detail,false);
    assert.deepEqual(currentPaths(t),['/_service/status','/api/me']);
  } finally {await t.close();}
});

test('disposed App does not accept retained mode callbacks', async () => {
  const t=await app({hash:'#screening?mode=images'});
  const old=modeButton(t.tree,'视频抽帧'); await t.close();
  const hash=t.state.navState.accepted.hash; click(old); await flush();
  assert.equal(t.state.navState.accepted.hash,hash);
});
