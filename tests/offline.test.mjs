import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import ts from 'typescript';
import {parse, compileScript} from '@vue/compiler-sfc';
import * as Vue from 'vue';
import {renderToString} from '@vue/server-renderer';

const require = createRequire(import.meta.url);
const vueURL = pathToFileURL(require.resolve('vue')).href;
const root = resolve(import.meta.dirname, '..');
let serial = 0;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise(setImmediate); };
const ready = () => ({site: 'online', home: 'reachable', api: 'ready', models: {face: 'ready', object: 'ready'}, camera: 'offline', checked_at: Date.now() / 1000, age_ms: 0, stale: false});
const offline = () => ({...ready(), home: 'unreachable', api: 'unavailable', models: {face: 'unknown', object: 'unknown'}, camera: 'unknown'});
const user = {id: 'test-admin', username: 'test-admin', role: '管理员', role_id: 'administrator', permissions: ['camera.read', 'camera.publish', 'subjects.read', 'subjects.write', 'alerts.read', 'agent.use']};
const json = (value, status = 200) => new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});

class Clock {
  now = 1000000; next = 0; timers = new Map();
  timeout = (fn, delay = 0) => {const id = ++this.next; this.timers.set(id, {fn, at: this.now + delay}); return id;};
  interval = (fn, delay) => {const id = ++this.next; this.timers.set(id, {fn, at: this.now + delay, repeat: delay}); return id;};
  clear = id => this.timers.delete(id);
  async advance(ms) {
    const end = this.now + ms;
    for (let n = 0; n < 10000; n++) {
      const entry = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      const [id, timer] = entry; this.now = timer.at;
      if (timer.repeat) timer.at += timer.repeat; else this.timers.delete(id);
      timer.fn(); await flush();
    }
    this.now = end; await flush();
  }
}
function environment(handler) {
  const clock = new Clock(), saved = new Map(), calls = [], streams = [], sockets = [], events = [], mediaRequests = [], drawn = [];
  const install = (key, value) => {saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, {configurable: true, writable: true, value});};
  const now = Date.now; Date.now = () => clock.now;
  const document = new EventTarget(); document.visibilityState = 'visible';
  document.createElement = type => type === 'video'
    ? {readyState: 2, videoWidth: 1280, videoHeight: 720, srcObject: null, play: async () => {}}
    : {width: 0, height: 0, getContext: () => ({fillRect() {}, drawImage(video) {drawn.push(video.srcObject?.track.getSettings().deviceId);}}), toBlob: callback => callback(new Blob(['frame'], {type: 'image/jpeg'}))};
  const window = new EventTarget(); Object.assign(window, {setTimeout: clock.timeout, clearTimeout: clock.clear, setInterval: clock.interval, clearInterval: clock.clear, confirm: () => true});
  const storage = new Map();
  class EventSourceMock {
    constructor(url) {this.url = url; this.listeners = new Map(); this.closed = false; events.push(this);}
    addEventListener(name, fn) {this.listeners.set(name, fn);}
    close() {this.closed = true;}
    message(value) {this.onmessage?.({data: typeof value === 'string' ? value : JSON.stringify(value)});}
    error() {this.onerror?.({});}
  }
  class SocketMock {
    static OPEN = 1;
    constructor(url) {this.url = url; this.readyState = 0; this.bufferedAmount = 0; this.sent = []; sockets.push(this);}
    open() {this.readyState = 1; this.onopen?.();}
    send(value) {this.sent.push(value); queueMicrotask(() => this.onmessage?.({data: 'ack'}));}
    close(code = 1000) {this.readyState = 3; queueMicrotask(() => this.onclose?.({code}));}
    drop() {this.readyState = 3; this.onclose?.({code: 1006});}
  }
  const media = (deviceId = 'test-camera') => {
    const track = new EventTarget();
    Object.assign(track, {stopped: false, readyState: 'live', stop() {this.stopped = true; this.readyState = 'ended';},
      end() {this.readyState = 'ended'; this.dispatchEvent(new Event('ended'));}, getSettings: () => ({deviceId})});
    const stream = {track, getTracks: () => [track], getVideoTracks: () => [track]}; streams.push(stream); return stream;
  };
  install('window', window); install('document', document);
  install('location', {hash: '#dashboard', protocol: 'https:', host: 'vision.test'});
  install('sessionStorage', {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)});
  install('navigator', {mediaDevices: {enumerateDevices: async () => [], getUserMedia: async options => {mediaRequests.push(options); return media(options.video.deviceId?.exact ?? 'test-camera');}}});
  install('EventSource', EventSourceMock); install('WebSocket', SocketMock);
  install('setTimeout', clock.timeout); install('clearTimeout', clock.clear);
  install('fetch', async (path, init = {}) => {calls.push({path: String(path), init, at: clock.now}); return handler(String(path), init);});
  return {clock, calls, streams, sockets, events, document, storage, media, mediaRequests, drawn,
    restore() {Date.now = now; for (const [key, descriptor] of saved) descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key];},
  };
}
function moduleURL(source, apiURL, cameraURL) {
  let code = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext}}).outputText;
  code = code.replace(/from\s*['"]vue['"]/g, 'from ' + JSON.stringify(vueURL));
  if (apiURL) code = code.replace(/from\s*['"]\.\/api['"]/g, 'from ' + JSON.stringify(apiURL));
  if (cameraURL) code = code.replace(/from\s*['"]\.\/camera['"]/g, 'from ' + JSON.stringify(cameraURL));
  for (const name of ['homeNavigation', 'homeRoutes', 'screeningTypes', 'screeningHistoryTypes', 'screeningRouteState']) {
    if (code.includes('./' + name)) code = code.replace(new RegExp('from\\s*[\'\"]\\./' + name + '[\'\"]', 'g'),
      'from ' + JSON.stringify(moduleURL(readFileSync(resolve(root, 'src', name + '.ts'), 'utf8'))));
  }
  code = code.replace(/import\s+(\w+)\s+from\s*['"]\.\.\/package\.json['"];?/g,
    (_all, name) => 'const ' + name + ' = ' + JSON.stringify(JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))) + ';');
  code = code.replace(/import\s+(\w+)\s+from\s*['"]\.\/(\w+)\.vue['"];?/g, (_all, local, name) => {
    if (!['ScreeningProgress', 'ScreeningResults', 'ScreeningHistory', 'TaskDetail'].includes(name)) return 'const ' + local + ' = { render: () => null };';
    const filename = resolve(root, 'src', name + '.vue');
    const {descriptor} = parse(readFileSync(filename, 'utf8'), {filename});
    const compiled = compileScript(descriptor, {id:name, inlineTemplate:true, fs:{fileExists:existsSync, readFile:path => readFileSync(path, 'utf8')}});
    return 'import ' + local + ' from ' + JSON.stringify(moduleURL(compiled.content, apiURL, cameraURL)) + ';';
  });
  code = code.replace(/import\s*\{([^}]+)\}\s*from\s*['"]lucide-vue-next['"];?/g,
    (_all, names) => 'const ' + names.split(',').map(x => x.trim()).filter(Boolean).map(x => x.split(/\s+as\s+/).at(-1) + ' = {render: () => null}').join(', ') + ';');
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial;
}
async function modules() {
  const apiURL = moduleURL(readFileSync(resolve(root, 'src/api.ts'), 'utf8'));
  const api = await import(apiURL);
  const cameraURL = moduleURL(readFileSync(resolve(root, 'src/camera.ts'), 'utf8'), apiURL);
  return {api, cameraURL, async component(name, template = false, serverSetup = '') {
    const original = readFileSync(resolve(root, 'src', name), 'utf8');
    const source = serverSetup ? original.replace('</script>', serverSetup + '\n</script>') : original;
    const {descriptor} = parse(source, {filename: name});
    const compiled = compileScript(descriptor, {id: 'test-' + ++serial, inlineTemplate: template});
    const component = (await import(moduleURL(compiled.content, apiURL, cameraURL))).default;
    if (!template) component.render = () => null;
    return component;
  }};
}
const renderer = Vue.createRenderer({
  createElement: type => ({type, children: [], parent: null}), createText: text => ({text}), createComment: text => ({comment: text}),
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children = node.parent.children.filter(x => x !== node);
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    node.parent = parent; if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node);
  },
  remove(node) {if (node.parent) {node.parent.children = node.parent.children.filter(x => x !== node); node.parent = null;}},
  setText(node, text) {node.text = text;}, setElementText(node, text) {node.text = text;}, patchProp(node, key, _previous, value) {node[key] = value;},
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
});
function mount(component, props = {}) {const app = renderer.createApp(component, props); const tree = {children: []}; const vm = app.mount(tree); return {state: vm.$.setupState, tree, unmount: () => app.unmount()};}
function authorize(api) {api.connection.phase = 'ready'; api.connection.managed = true; api.setAuthentication('authenticated');}
async function mountCamera() {
  const loaded = await modules(); authorize(loaded.api); const {useCamera} = await import(loaded.cameraURL); let control;
  const mounted = mount({setup() {control = useCamera(); return {};}, render: () => null});
  return {...loaded, control, unmount: mounted.unmount};
}
const deferred = () => {let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};};
const cameraDevice = deviceId => ({deviceId, label: deviceId, kind: 'videoinput'});

test('request budgets distinguish status, ordinary GET, chat/test and uploads', async () => {
  const env = environment(() => json({}));
  try {const {api} = await modules(); assert.equal(api.requestTimeout('/api/me'), 15000); assert.equal(api.requestTimeout('/_service/status'), 8000); assert.equal(api.requestTimeout('/api/chat', {method: 'POST'}), 115000); assert.equal(api.requestTimeout('/api/agent/connection/test', {method: 'POST'}), 115000); assert.equal(api.requestTimeout('/api/attachments', {method: 'POST', body: new FormData()}), 120000);} finally {env.restore();}
});

test('HTML denial and ordinary/model 503 never clear authentication or retry a write', async () => {
  let mode = 'model';
  const env = environment(path => path === '/_service/status' ? json(ready()) : mode === 'model' ? json({detail: '模型暂未就绪'}, 503) : new Response('<html>WAF</html>', {status: 403, headers: {'Content-Type': 'text/html'}}));
  try {
    const {api} = await modules(); authorize(api); let reset = 0; api.onUnauthorized(() => reset++);
    await assert.rejects(api.api('/api/chat', {method: 'POST'}), e => e.status === 503 && e.kind === 'http' && e.message === '模型暂未就绪');
    assert.equal(api.connection.phase, 'ready'); assert.equal(reset, 0);
    mode = 'waf'; await assert.rejects(api.api('/api/chat', {method: 'POST'}), e => e.status === 403 && e.kind === 'forbidden' && !e.message.includes('<html>'));
    await flush(); assert.equal(reset, 0); assert.equal(api.connection.auth, 'authenticated');
    assert.equal(env.calls.filter(c => c.path === '/api/chat').length, 2);
  } finally {env.restore();}
});

test('edge error requires status confirmation; readable 422 stays an application error', async () => {
  let unavailable = false;
  const env = environment(path => path === '/_service/status' ? json(unavailable ? offline() : ready()) : json({code: 'HOME_UNAVAILABLE', detail: '上游暂不可达'}, 503));
  try {
    const {api} = await modules(); authorize(api);
    await assert.rejects(api.api('/api/chat', {method: 'POST'}), e => e.kind === 'edge'); await flush(); assert.equal(api.connection.phase, 'ready');
    unavailable = true; await env.clock.advance(1600); await api.probeStatus(); assert.equal(api.connection.phase, 'offline'); assert.equal(api.connection.auth, 'unknown');
    const writes = env.calls.length; await assert.rejects(api.api('/api/chat', {method: 'POST'}), e => e.kind === 'unavailable'); assert.equal(env.calls.length, writes);
    authorize(api); globalThis.fetch = async () => json({detail: '公网仅允许已验证星驰 DSH'}, 422);
    await assert.rejects(api.api('/api/agent/connection/test', {method: 'POST'}), e => e.status === 422 && e.message === '公网仅允许已验证星驰 DSH' && !e.resultUnknown);
    assert.equal(api.connection.phase, 'ready'); assert.equal(api.connection.auth, 'authenticated');
  } finally {env.restore();}
});

test('timeouts include response bodies and cancellation/late replies cannot overwrite a new generation', async () => {
  let complete;
  const env = environment(path => path === '/_service/status' ? json(ready()) : new Promise(resolve => {complete = resolve;}));
  try {
    const {api} = await modules(); authorize(api);
    const timed = api.api('/api/chat', {method: 'POST', timeoutMs: 5}); const checked = assert.rejects(timed, e => e.kind === 'timeout' && e.resultUnknown);
    await env.clock.advance(5); await checked;
    const old = api.api('/api/subjects'); const discarded = assert.rejects(old, e => e.kind === 'cancelled'); api.invalidateRequests(); await discarded;
    complete(json([{id: 'old'}])); await flush();
    const abort = new AbortController(); const pending = api.api('/api/subjects', {signal: abort.signal}); const cancelled = assert.rejects(pending, e => e.kind === 'cancelled' && !e.resultUnknown); abort.abort(); await cancelled;
    globalThis.fetch = async () => ({ok: true, status: 200, headers: new Headers({'Content-Type': 'application/json'}), json: () => new Promise(() => {})});
    const body = api.api('/api/subjects', {timeoutMs: 5}); const bodyChecked = assert.rejects(body, e => e.kind === 'timeout'); await flush(); await env.clock.advance(5); await bodyChecked;
  } finally {env.restore();}
});

test('status probes are shared, malformed/timeout status is unknown, and backoff is bounded', async () => {
  let finish;
  const env = environment(() => new Promise(resolve => {finish = resolve;}));
  try {
    const {api} = await modules(); const one = api.probeStatus(), two = api.probeStatus(); assert.equal(one, two); assert.equal(env.calls.length, 1);
    finish(json({site: 'online'})); await one; assert.equal(api.connection.phase, 'unknown');
    assert.deepEqual([0, 1, 2, 3, 9].map(n => api.statusDelay(n)), [10000, 20000, 40000, 60000, 60000]);
    const stop = api.startStatusMonitoring(); await env.clock.advance(2000); const stalled = api.probeStatus(); await env.clock.advance(8000); await stalled; assert.equal(api.connection.phase, 'unknown'); stop();
  } finally {env.restore();}
});

test('batch grouping honors the server limit and rejects oversized files before uploading', async () => {
  const env = environment(() => json({}));
  try {
    const {api} = await modules(); const files = Array.from({length: 12}, () => ({size: 10 * 1024 * 1024}));
    assert.deepEqual(api.uploadBatches(files, 5).map(g => g.length), [5, 5, 2]);
    assert.deepEqual(api.uploadBatches(files, 40).map(g => g.length), [6, 6]);
    assert.throws(() => api.uploadBatches(files, 0)); assert.throws(() => api.uploadBatches([{size: 10 * 1024 * 1024 + 1}], 5)); assert.equal(env.calls.length, 0);
  } finally {env.restore();}
});

test('initial offline startup settles without /me or realtime connections; recovery validates once', async () => {
  let home = false;
  const env = environment(path => path === '/_service/status' ? json(home ? ready() : offline()) : path === '/api/me' ? json(user) : json([]));
  let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush();
    assert.equal(mounted.state.initializing, false); assert.equal(mounted.state.user, null); assert.equal(env.calls.filter(c => c.path === '/api/me').length, 0); assert.equal(env.events.length, 0);
    home = true; await env.clock.advance(2000); await loaded.api.probeStatus(); await flush();
    assert.equal(env.calls.filter(c => c.path === '/api/me').length, 1); assert.equal(loaded.api.connection.auth, 'authenticated'); assert.equal(env.events.length, 1);
    const before = env.calls.filter(c => c.path === '/api/me').length;
    await Promise.all([loaded.api.probeStatus(), loaded.api.probeStatus()]); await flush(); assert.equal(env.calls.filter(c => c.path === '/api/me').length, before);
    await env.clock.advance(2000); await loaded.api.probeStatus(); await flush(); assert.equal(env.calls.filter(c => c.path === '/api/me').length, before + 1); assert.equal(env.events.length, 1);
    assert.equal(env.sockets.length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('offline logout clears and locks locally; recovery does not silently restore server cookies', async () => {
  let home = true;
  const env = environment(path => path === '/_service/status' ? json(home ? ready() : offline()) : path === '/api/me' ? json(user) : json({}));
  let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush(); assert.equal(mounted.state.user.id, user.id);
    home = false; await env.clock.advance(2000); await loaded.api.probeStatus(); await flush();
    await mounted.state.logout(); assert.equal(mounted.state.user, null); assert.equal(loaded.api.connection.locked, true); assert.match(mounted.state.loginError, /未确认/);
    assert.equal(env.calls.filter(c => c.path === '/api/logout').length, 0);
    const before = env.calls.filter(c => c.path === '/api/me').length;
    home = true; await env.clock.advance(2000); await loaded.api.probeStatus(); await flush();
    assert.equal(env.calls.filter(c => c.path === '/api/me').length, before); assert.equal(mounted.state.user, null); assert.equal(env.storage.get('linlang-local-lock'), '1');
  } finally {mounted?.unmount(); env.restore();}
});

test('401 resets authentication; 403 or /me 503 preserve an unverified existing user', async () => {
  let response = 200;
  const env = environment(path => path === '/_service/status' ? json(ready()) : response === 200 ? json(user) : json({detail: 'test denial'}, response));
  let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush();
    response = 503; await mounted.state.refreshUser(); assert.equal(loaded.api.connection.auth, 'unknown'); assert.equal(mounted.state.user.id, user.id);
    response = 403; await mounted.state.refreshUser(); assert.equal(loaded.api.connection.auth, 'forbidden'); assert.equal(mounted.state.user.id, user.id);
    response = 401; await mounted.state.refreshUser(); assert.equal(loaded.api.connection.auth, 'anonymous'); assert.equal(mounted.state.user, null);
  } finally {mounted?.unmount(); env.restore();}
});

test('camera releases media on failure/offline, never reconnects by itself, capture remains 5fps', async () => {
  const env = environment(() => json(ready())); let mounted, control;
  try {
    const loaded = await modules(); authorize(loaded.api); const {useCamera} = await import(loaded.cameraURL);
    mounted = mount({setup() {control = useCamera(); return {};}, render: () => null});
    await control.start(); assert.equal(env.sockets.length, 1); env.sockets[0].open(); await env.clock.advance(1000); assert.equal(env.sockets[0].sent.length, 5);
    env.sockets[0].drop(); await flush(); assert.equal(env.streams[0].track.stopped, true); assert.equal(control.active.value, false);
    await env.clock.advance(20000); assert.equal(env.sockets.length, 1);
    await control.start(); env.sockets[1].open(); loaded.api.connection.phase = 'offline'; await flush(); assert.equal(env.streams[1].track.stopped, true);
    loaded.api.connection.phase = 'ready'; await env.clock.advance(20000); assert.equal(env.sockets.length, 2);
  } finally {mounted?.unmount(); env.restore();}
});

test('Dashboard retains stale alerts, bounds preview to 1fps, pauses hidden preview', async () => {
  let failAlerts = false;
  const env = environment(path => path.startsWith('/api/camera/frame') ? new Response('image', {headers: {'Content-Type': 'image/jpeg'}}) : path.startsWith('/api/alerts') ? failAlerts ? json({detail: 'offline'}, 503) : json([{id: 'old-alert', score: 0.9}]) : json(ready()));
  let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api);
    const camera = {id: 'laptop', state: 'online', frame_version: 1, size: [1280, 720], faces: [], detections: [], fps: 5, mode: 'face', last_session: null};
    const props = Vue.reactive({camera, counts: {pending: 1, confirmed: 0, dismissed: 0}, canPublish: true, canEnroll: true, liveFresh: true, control: {stop() {}}});
    mounted = mount(await loaded.component('Dashboard.vue'), props); await flush();
    for (let i = 2; i <= 26; i++) {props.camera.frame_version = i; await env.clock.advance(200);}
    const frames = env.calls.filter(c => c.path.startsWith('/api/camera/frame')); assert.ok(frames.length <= 6, 'no more than one preview fetch per second');
    for (let i = 1; i < frames.length; i++) assert.ok(frames[i].at - frames[i - 1].at >= 1000);
    loaded.api.connection.visible = false; await flush(); const count = frames.length; await env.clock.advance(5000);
    assert.equal(env.calls.filter(c => c.path.startsWith('/api/camera/frame')).length, count);
    loaded.api.connection.visible = true; failAlerts = true; await flush(); await mounted.state.loadAlerts(); assert.equal(mounted.state.recent[0].id, 'old-alert'); assert.equal(mounted.state.recentStale, true);
  } finally {mounted?.unmount(); env.restore();}
});

test('recovery waits for chained page GETs before one SSE, including changed permissions', async () => {
  let home = true, changed = false, immediate = false, finishList, finishDetail;
  const env = environment(path => {
    if (path === '/_service/status') return json(home ? ready() : offline());
    if (path === '/api/me') return json(changed ? {...user, role: '新角色', permissions: user.permissions.filter(p => p !== 'agent.use')} : user);
    if (path === '/api/camera') return json({state: 'offline', size: [1280, 720], faces: [], detections: [], fps: 0});
    if (path === '/api/alerts/counts') return json({pending: 2, confirmed: 0, dismissed: 0});
    if (immediate) return json([]);
    return new Promise(resolve => {if (path === '/api/subjects') finishList = resolve; else finishDetail = resolve;});
  });
  let mounted, stop;
  try {
    const loaded = await modules();
    stop = Vue.watch(() => loaded.api.connection.refreshVersion, () => {
      void (async () => {await loaded.api.api('/api/subjects'); await loaded.api.api('/api/subjects/a');})().catch(() => {});
    });
    mounted = mount(await loaded.component('App.vue')); await flush(); assert.equal(env.events.length, 0); assert.equal(typeof finishList, 'function');
    finishList(json([])); await flush(); assert.equal(env.events.length, 0); assert.equal(typeof finishDetail, 'function');
    finishDetail(json({})); await flush(); assert.equal(env.events.length, 1);
    home = false; await env.clock.advance(2000); await loaded.api.probeStatus(); await flush(); assert.equal(env.events[0].closed, true);
    home = true; changed = true; immediate = true; await env.clock.advance(2000); await loaded.api.probeStatus(); await flush();
    assert.equal(env.calls.filter(c => c.path === '/api/me').length, 2); assert.equal(env.events.length, 2); assert.equal(mounted.state.user.role, '新角色'); assert.equal(env.sockets.length, 0);
  } finally {stop?.(); mounted?.unmount(); env.restore();}
});

test('SSE errors close native retry, reconnect only once after validation, camera stays manual', async () => {
  const env = environment(path => path === '/_service/status' ? json(ready()) : path === '/api/me' ? json(user) : json([]));
  let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush();
    await mounted.state.control.start(); env.sockets[0].open(); assert.equal(mounted.state.control.active.value, true);
    const source = env.events[0]; source.error(); source.error(); await flush(); assert.equal(source.closed, true); assert.equal(env.streams[0].track.stopped, true);
    source.message('malformed late event'); assert.equal(mounted.state.camera, null);
    await env.clock.advance(2000); await loaded.api.probeStatus(); await flush(); assert.equal(env.events.length, 2); assert.equal(env.sockets.length, 1); assert.equal(mounted.state.control.active.value, false);
    await env.clock.advance(16000); assert.equal(env.events[1].closed, true, 'silent initial SSE must have a deadline');
  } finally {mounted?.unmount(); env.restore();}
});

test('becoming visible revalidates before page refresh without changing an active capture', async () => {
  let hold = false, finishMe;
  const env = environment(path => path === '/_service/status' ? json(ready()) : path === '/api/me' ? hold ? new Promise(resolve => {finishMe = resolve;}) : json(user) : json([]));
  let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush();
    await mounted.state.control.start(); env.sockets[0].open();
    env.document.visibilityState = 'hidden'; env.document.dispatchEvent(new Event('visibilitychange')); await flush();
    assert.equal(env.events[0].closed, true); assert.equal(env.streams[0].track.stopped, false);
    await env.clock.advance(2000); hold = true; env.document.visibilityState = 'visible'; env.document.dispatchEvent(new Event('visibilitychange')); await flush();
    assert.equal(loaded.api.connection.revalidating, true); assert.equal(env.events.length, 1); assert.equal(env.streams[0].track.stopped, false);
    const count = env.calls.length; await assert.rejects(loaded.api.api('/api/subjects'), e => e.kind === 'unavailable'); assert.equal(env.calls.length, count);
    finishMe(json(user)); await flush(); assert.equal(loaded.api.connection.revalidating, false); assert.equal(env.events.length, 2); assert.equal(env.sockets.length, 1); assert.equal(env.streams[0].track.stopped, false);
  } finally {mounted?.unmount(); env.restore();}
});

test('late camera permission grant after offline is immediately released', async () => {
  const env = environment(() => json(ready())); let mounted, control, finish;
  try {
    const loaded = await modules(); authorize(loaded.api); const {useCamera} = await import(loaded.cameraURL);
    globalThis.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {finish = resolve;});
    mounted = mount({setup() {control = useCamera(); return {};}, render: () => null});
    const starting = control.start(); loaded.api.connection.phase = 'offline'; await flush(); const stream = env.media(); finish(stream); await starting;
    assert.equal(stream.track.stopped, true); assert.equal(control.active.value, false); assert.equal(env.sockets.length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('camera idle selection stays idle; live switching uses actual new media with one socket/timer at the original 5fps', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const {control} = camera;
    navigator.mediaDevices.enumerateDevices = async () => ['a', 'b'].map(cameraDevice);
    await control.selectDevice('a'); assert.equal(env.mediaRequests.length, 0); assert.equal(env.sockets.length, 0);
    await control.start(); const socket = env.sockets[0]; socket.open(); await env.clock.advance(200);
    assert.equal(control.activeDeviceId.value, 'a'); assert.equal(env.drawn.at(-1), 'a');
    const opening = deferred(); navigator.mediaDevices.getUserMedia = () => opening.promise;
    const switching = control.selectDevice('b');
    assert.equal(env.streams[0].track.stopped, true); assert.equal(control.opening.value, true); assert.equal(control.activeDeviceId.value, '');
    assert.match(control.streamState.value, /切换/); await env.clock.advance(1000); assert.equal(socket.sent.length, 1);
    opening.resolve(env.media('b')); await switching;
    assert.equal(control.activeDeviceId.value, 'b'); assert.equal(control.device.value, 'b'); assert.equal(control.opening.value, false);
    assert.equal(env.sockets.length, 1); assert.equal(env.clock.timers.size, 1);
    await env.clock.advance(1000); assert.equal(socket.sent.length, 6); assert.equal(env.drawn.at(-1), 'b');
  } finally {camera?.unmount(); env.restore();}
});

test('camera rapid choices discard late media and stale failures without disturbing the last selected device', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const {control} = camera;
    await control.start(); env.sockets[0].open();
    const pendingB = deferred(), pendingD = deferred();
    navigator.mediaDevices.getUserMedia = options => options.video.deviceId.exact === 'b' ? pendingB.promise
      : options.video.deviceId.exact === 'd' ? pendingD.promise : Promise.resolve(env.media(options.video.deviceId.exact));
    const b = control.selectDevice('b'); await control.selectDevice('c'); const c = env.streams.at(-1);
    const lateB = env.media('b'); pendingB.resolve(lateB); await b;
    assert.equal(lateB.track.stopped, true); assert.equal(c.track.stopped, false); assert.equal(control.activeDeviceId.value, 'c');
    const d = control.selectDevice('d'); await control.selectDevice('e'); const e = env.streams.at(-1);
    pendingD.reject(new DOMException('', 'NotAllowedError')); await d;
    assert.equal(c.track.stopped, true); assert.equal(e.track.stopped, false); assert.equal(control.activeDeviceId.value, 'e');
    assert.equal(control.message.value, ''); assert.equal(env.sockets.length, 1); assert.equal(env.clock.timers.size, 1);
  } finally {camera?.unmount(); env.restore();}
});

test('camera switching before socket open retains the connecting transport and starts exactly one frame loop', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const {control} = camera; await control.start();
    const socket = env.sockets[0], pending = deferred(); navigator.mediaDevices.getUserMedia = () => pending.promise;
    const opening = control.selectDevice('b'); socket.open();
    assert.match(control.streamState.value, /切换/); await env.clock.advance(1000); assert.equal(socket.sent.length, 0);
    pending.resolve(env.media('b')); await opening; await env.clock.advance(1000);
    assert.equal(env.sockets.length, 1); assert.equal(env.clock.timers.size, 1); assert.equal(socket.sent.length, 5);
    assert.equal(control.streamState.value, '采集中'); assert.equal(control.activeDeviceId.value, 'b');
  } finally {camera?.unmount(); env.restore();}
});

test('camera unavailable or denied switching stops transport with readable feedback and never falls back or restarts', async () => {
  for (const [name, hint] of [['NotFoundError', /不存在|断开/], ['OverconstrainedError', /不存在|断开/], ['NotAllowedError', /拒绝/], ['NotReadableError', /无法打开/]]) {
    const env = environment(() => json(ready())); let camera;
    try {
      camera = await mountCamera(); const {control} = camera; await control.start(); env.sockets[0].open();
      let attempts = 0; navigator.mediaDevices.getUserMedia = async () => {attempts++; throw new DOMException('', name);};
      await control.selectDevice('missing');
      assert.equal(env.streams[0].track.stopped, true); assert.equal(control.active.value, false); assert.equal(control.opening.value, false);
      assert.equal(control.activeDeviceId.value, ''); assert.match(control.message.value, hint); assert.equal(env.sockets[0].readyState, 3);
      await env.clock.advance(30000); assert.equal(attempts, 1); assert.equal(env.sockets.length, 1); assert.equal(env.clock.timers.size, 0);
    } finally {camera?.unmount(); env.restore();}
  }
});

test('camera stop invalidates pending initial permission and device switches, releasing every late grant', async () => {
  for (const duringSwitch of [false, true]) {
    const env = environment(() => json(ready())); let camera;
    try {
      camera = await mountCamera(); const {control} = camera;
      if (duringSwitch) {await control.start(); env.sockets[0].open();}
      const pending = deferred(); navigator.mediaDevices.getUserMedia = () => pending.promise;
      const opening = duringSwitch ? control.selectDevice('b') : control.start(); control.stop();
      const late = env.media(duringSwitch ? 'b' : 'test-camera'); pending.resolve(late); await opening;
      assert.equal(late.track.stopped, true); assert.equal(control.active.value, false); assert.equal(control.opening.value, false);
      assert.equal(control.activeDeviceId.value, ''); assert.equal(env.sockets.length, duringSwitch ? 1 : 0); assert.equal(env.clock.timers.size, 0);
      await control.selectDevice('remember-only'); assert.equal(control.active.value, false); assert.equal(env.sockets.length, duringSwitch ? 1 : 0);
    } finally {camera?.unmount(); env.restore();}
  }
});

test('camera releases pending video.play media immediately on stop or superseding selection', async () => {
  for (const action of ['stop', 'switch']) {
    const env = environment(() => json(ready())); let camera;
    try {
      camera = await mountCamera(); const {control} = camera; await control.start(); env.sockets[0].open();
      const pending = deferred(), create = env.document.createElement; let pendingVideo;
      env.document.createElement = type => {const element = create(type); if (type === 'video' && !pendingVideo) {pendingVideo = element; element.play = () => pending.promise;} return element;};
      const opening = control.selectDevice('b'); await flush(); const b = env.streams.at(-1);
      assert.equal(b.track.stopped, false); assert.equal(control.opening.value, true);
      if (action === 'stop') control.stop(); else await control.selectDevice('c');
      assert.equal(b.track.stopped, true); assert.equal(pendingVideo.srcObject, null);
      pending.resolve(); await opening;
      assert.equal(control.active.value, action === 'switch'); assert.equal(control.activeDeviceId.value, action === 'switch' ? 'c' : '');
      if (action === 'switch') assert.equal(env.streams.at(-1).track.stopped, false);
      assert.equal(env.sockets.length, 1); assert.equal(control.opening.value, false);
    } finally {camera?.unmount(); env.restore();}
  }
});

test('camera stop during initial video.play releases its stream and late playback cannot create a socket', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const pending = deferred(), create = env.document.createElement; let video;
    env.document.createElement = type => {const element = create(type); if (type === 'video') {video = element; element.play = () => pending.promise;} return element;};
    const starting = camera.control.start(); await flush(); camera.control.stop();
    assert.equal(env.streams[0].track.stopped, true); assert.equal(video.srcObject, null);
    pending.resolve(); await starting;
    assert.equal(camera.control.active.value, false); assert.equal(env.sockets.length, 0); assert.equal(env.clock.timers.size, 0);
  } finally {camera?.unmount(); env.restore();}
});

test('camera ignores an old track ended event but releases a currently lost device', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const {control} = camera; await control.start(); env.sockets[0].open(); const old = env.streams[0];
    await control.selectDevice('b'); old.track.end(); assert.equal(control.active.value, true); assert.equal(control.activeDeviceId.value, 'b');
    env.streams.at(-1).track.end(); assert.equal(control.active.value, false); assert.match(control.message.value, /已断开/);
    await env.clock.advance(30000); assert.equal(env.sockets.length, 1); assert.equal(env.streams.length, 2);
  } finally {camera?.unmount(); env.restore();}
});

test('camera socket loss or auth/offline invalidation cancels a pending switch without reopening media', async () => {
  for (const action of ['socket', 'offline', 'forbidden']) {
    const env = environment(() => json(ready())); let camera;
    try {
      camera = await mountCamera(); const {control, api} = camera; await control.start(); env.sockets[0].open();
      const pending = deferred(); navigator.mediaDevices.getUserMedia = () => pending.promise; const opening = control.selectDevice('b');
      if (action === 'socket') env.sockets[0].drop(); else if (action === 'offline') api.connection.phase = 'offline'; else api.setAuthentication('forbidden');
      const late = env.media('b'); pending.resolve(late); await opening; await flush();
      assert.equal(late.track.stopped, true); assert.equal(control.active.value, false); assert.equal(control.activeDeviceId.value, '');
      authorize(api); await env.clock.advance(30000); assert.equal(env.sockets.length, 1); assert.equal(env.clock.timers.size, 0);
    } finally {camera?.unmount(); env.restore();}
  }
});

test('camera rejects a wrong or unverifiable explicit device instead of reporting a successful switch', async () => {
  for (const actual of ['wrong-device', '']) {
    const env = environment(() => json(ready())); let camera;
    try {
      camera = await mountCamera(); const {control} = camera; await control.start(); env.sockets[0].open();
      const wrong = env.media(actual); navigator.mediaDevices.getUserMedia = async () => wrong; await control.selectDevice('requested');
      assert.equal(wrong.track.stopped, true); assert.equal(control.active.value, false); assert.equal(control.activeDeviceId.value, '');
      assert.match(control.message.value, /未返回所选摄像头/); assert.equal(env.sockets.length, 1); assert.equal(env.sockets[0].readyState, 3);
    } finally {camera?.unmount(); env.restore();}
  }
});

test('camera stale encoding callbacks cannot send an old camera frame or clear the new encoder busy state', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    const callbacks = [], create = env.document.createElement;
    env.document.createElement = type => {const element = create(type); if (type === 'canvas') element.toBlob = callback => callbacks.push(callback); return element;};
    camera = await mountCamera(); const {control} = camera; await control.start(); env.sockets[0].open();
    await env.clock.advance(200); assert.equal(callbacks.length, 1);
    await control.selectDevice('b'); await env.clock.advance(200); assert.equal(callbacks.length, 2);
    callbacks[0](new Blob(['old'])); await env.clock.advance(400);
    assert.equal(env.sockets[0].sent.length, 0); assert.equal(callbacks.length, 2, 'old callback must not release the newer encoder');
    callbacks[1](new Blob(['new'])); await flush(); assert.equal(env.sockets[0].sent.length, 1);
    assert.equal(await env.sockets[0].sent[0].text(), 'new'); assert.equal(env.drawn.at(-1), 'b');
    await env.clock.advance(200); assert.equal(callbacks.length, 3);
    control.stop(); callbacks[2](new Blob(['stopped'])); assert.equal(env.sockets[0].sent.length, 1);
  } finally {camera?.unmount(); env.restore();}
});

test('camera stale device enumeration cannot override explicit selection or a newer enumeration', async () => {
  const env = environment(() => json(ready())); let camera;
  try {
    camera = await mountCamera(); const {control} = camera;
    const pending = deferred(); navigator.mediaDevices.enumerateDevices = () => pending.promise; const listing = control.refreshDevices();
    await control.selectDevice('b'); pending.resolve([cameraDevice('a')]); await listing;
    assert.equal(control.device.value, 'b'); assert.equal(env.mediaRequests.length, 0);
    const old = deferred(), recent = deferred(); let calls = 0;
    navigator.mediaDevices.enumerateDevices = () => ++calls === 1 ? old.promise : recent.promise;
    const previous = control.refreshDevices(), next = control.refreshDevices();
    recent.resolve([cameraDevice('b')]); await next; old.resolve([cameraDevice('a')]); await previous;
    assert.deepEqual(control.devices.value.map(item => item.deviceId), ['b']); assert.equal(control.device.value, 'b');
    camera.api.setAuthentication('forbidden'); await control.selectDevice('forbidden'); await control.start();
    assert.equal(control.device.value, 'b'); assert.equal(env.mediaRequests.length, 0); assert.equal(env.sockets.length, 0);
  } finally {camera?.unmount(); env.restore();}
});

test('Dashboard camera selector stays operable during capture and dispatches only explicit device changes', async () => {
  const env = environment(() => json([])); let camera, dashboard;
  try {
    camera = await mountCamera(); const {control} = camera; navigator.mediaDevices.enumerateDevices = async () => ['a', 'b'].map(cameraDevice);
    await control.refreshDevices(); await control.start(); env.sockets[0].open();
    dashboard = mount(await camera.component('Dashboard.vue', true), {camera: null, counts: null, canPublish: true, canEnroll: false, liveFresh: true, control});
    await flush();
    const find = node => node.type === 'select' && node['aria-label'] === '选择摄像头' ? node : (node.children ?? []).map(find).find(Boolean);
    const selector = find(dashboard.tree); assert.ok(selector); assert.equal(selector.disabled, false);
    selector.onChange({target: {value: 'b'}}); await flush();
    assert.equal(control.device.value, 'b'); assert.equal(control.activeDeviceId.value, 'b'); assert.equal(env.sockets.length, 1);
    camera.api.connection.phase = 'offline'; await flush(); assert.equal(selector.disabled, true); assert.equal(control.active.value, false);
  } finally {dashboard?.unmount(); camera?.unmount(); env.restore();}
});

test('Records ignores old selections, pauses polling and never resumes a failed upload batch', async () => {
  const item = id => ({id, code: id, label: id, notes: '', enabled: true, mode: 'face', active_revision: null, updated_at: 1000});
  const detail = id => ({...item(id), photos: [], jobs: [], photo_limit: 500, batch_limit: 5});
  let finishA, finishB, failing = false, batchCalls = 0;
  const env = environment((path, init) => {
    if (path === '/api/subjects') return json([item('a'), item('b')]);
    if (path.endsWith('/photos/batch')) {batchCalls++; return batchCalls === 1 ? json({accepted: Array.from({length: 5}, (_, i) => ({id: String(i), filename: String(i)})), errors: []}) : json({detail: 'upload interrupted'}, 503);}
    if (failing) return json({detail: 'detail unavailable'}, 503);
    if (path === '/api/subjects/a') return new Promise(resolve => {finishA = resolve;});
    if (path === '/api/subjects/b' && !finishB) return new Promise(resolve => {finishB = resolve;});
    return json(detail('b'));
  });
  let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.choose('b'); await flush(); finishB(json(detail('b'))); await flush(); finishA(json(detail('a'))); await flush(); assert.equal(mounted.state.selected, 'b'); assert.equal(mounted.state.detail.id, 'b');
    failing = true; await env.clock.advance(10000); assert.equal(mounted.state.detail.id, 'b'); assert.equal(mounted.state.detailStale, true);
    loaded.api.connection.phase = 'offline'; const before = env.calls.length; await env.clock.advance(30000); assert.equal(env.calls.length, before);
    loaded.api.connection.phase = 'ready'; failing = false;
    const files = Array.from({length: 12}, (_, i) => new File(['image'], i + '.jpg', {type: 'image/jpeg'}));
    mounted.state.upload({target: {files, value: 'selected'}}); await flush(); await flush();
    assert.equal(batchCalls, 2); assert.equal(mounted.state.uploadState.processed, 5); assert.match(mounted.state.error, /确认成功/);
    await env.clock.advance(20000); assert.equal(batchCalls, 2);
  } finally {mounted?.unmount(); env.restore();}
});

test('Assistant preserves a cancelled chat draft and displays server public-mode 422 verbatim', async () => {
  const env = environment((path, init) => {
    if (path === '/api/chat' && init.method === 'POST') return new Promise(() => {});
    if (path === '/api/chat') return json([]);
    if (path === '/api/agent/connection/test') return json({detail: '公网仅允许已验证星驰 DSH'}, 422);
    return json({configured: true, source: 'account', provider: 'dsh', label: 'Fixture', model: 'fixture', base_url: 'https://example.invalid/v1', api_key_set: true});
  });
  let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: true, canCapture: true}); await flush();
    mounted.state.question = '保留这条草稿'; const pending = mounted.state.send(); await flush(); loaded.api.invalidateRequests(); await pending;
    assert.equal(mounted.state.question, '保留这条草稿'); assert.equal(mounted.state.busy, false); assert.equal(mounted.state.thread.length, 0); assert.match(mounted.state.error, /结果尚未确认/);
    loaded.api.connection.refreshVersion += 1; await flush(); assert.equal(env.calls.filter(c => c.path === '/api/chat' && c.init.method === 'POST').length, 1);
    await mounted.state.testConnection(); assert.equal(mounted.state.connectionError, '公网仅允许已验证星驰 DSH'); assert.equal(loaded.api.connection.phase, 'ready');
  } finally {mounted?.unmount(); env.restore();}
});

function composerEvent(options = {}, type = 'keydown') {
  const event = new Event(type, {cancelable: true});
  for (const [name, value] of Object.entries({key: 'Enter', keyCode: 13, isComposing: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, ...options})) {
    Object.defineProperty(event, name, {value});
  }
  return event;
}
function keyboardFixture(path, init) {
  if (path === '/_service/status') return json(ready());
  if (path === '/api/chat') return init.method === 'POST'
    ? json({id: 'keyboard-fixture-chat', question: JSON.parse(init.body).question, answer: 'Mock response only', results: [], created_at: 1000})
    : json([]);
  return json({configured: true, source: 'account', provider: 'dsh', label: 'Fixture', model: 'fixture', base_url: 'https://example.invalid/v1', api_key_set: true});
}
const keyboardWrites = env => env.calls.filter(call => call.path === '/api/chat' && call.init.method === 'POST');

test('assistant plain Enter sends exactly once through the existing send path', async () => {
  const env = environment(keyboardFixture); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
    mounted.state.question = '  合成键盘测试  '; const event = composerEvent(); mounted.state.composerKeydown(event); await flush();
    assert.equal(event.defaultPrevented, true); assert.equal(keyboardWrites(env).length, 1);
    assert.equal(JSON.parse(keyboardWrites(env)[0].init.body).question, '合成键盘测试'); assert.equal(mounted.state.question, ''); assert.equal(mounted.state.thread.length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('assistant Shift+Enter preserves native newline and Ctrl+Enter remains compatible', async () => {
  const env = environment(keyboardFixture); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
    mounted.state.question = '第一行';
    for (const options of [{shiftKey: true}, {shiftKey: true, ctrlKey: true}]) {
      const event = composerEvent(options); mounted.state.composerKeydown(event); await flush();
      assert.equal(event.defaultPrevented, false); assert.equal(keyboardWrites(env).length, 0); assert.equal(mounted.state.question, '第一行');
    }
    const ctrl = composerEvent({ctrlKey: true}); mounted.state.composerKeydown(ctrl); await flush();
    assert.equal(ctrl.defaultPrevented, true); assert.equal(keyboardWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('assistant IME confirmation Enter is not sent before or just after compositionend until keyup', async () => {
  const env = environment(keyboardFixture); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
    mounted.state.question = '中文候选'; mounted.state.startComposerComposition();
    const confirming = composerEvent(); mounted.state.composerKeydown(confirming); mounted.state.endComposerComposition();
    const samePress = composerEvent(); mounted.state.composerKeydown(samePress); await flush();
    assert.equal(confirming.defaultPrevented, false); assert.equal(samePress.defaultPrevented, false); assert.equal(keyboardWrites(env).length, 0);
    mounted.state.composerKeyup(composerEvent({}, 'keyup'));
    mounted.state.composerKeydown(composerEvent()); await flush(); assert.equal(keyboardWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('assistant respects native composing/keyCode229 signals and clears cancelled composition on blur', async () => {
  const env = environment(keyboardFixture); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
    mounted.state.question = '尚未确认';
    for (const options of [{isComposing: true}, {keyCode: 229}]) {
      const event = composerEvent(options); mounted.state.composerKeydown(event); await flush();
      assert.equal(event.defaultPrevented, false); assert.equal(keyboardWrites(env).length, 0);
      mounted.state.composerKeyup(composerEvent({}, 'keyup'));
    }
    mounted.state.startComposerComposition(); mounted.state.resetComposerComposition();
    mounted.state.composerKeydown(composerEvent()); await flush(); assert.equal(keyboardWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('assistant keyboard keeps busy, empty, attachment, offline and forbidden guards without chat writes', async () => {
  for (const condition of ['busy', 'empty', 'attaching', 'offline', 'forbidden']) {
    const env = environment(keyboardFixture); let mounted;
    try {
      const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
      mounted.state.question = condition === 'empty' ? '  \n ' : '保留草稿';
      if (condition === 'busy') mounted.state.busy = true;
      if (condition === 'attaching') mounted.state.attaching = true;
      if (condition === 'offline') loaded.api.connection.phase = 'offline';
      if (condition === 'forbidden') loaded.api.setAuthentication('forbidden');
      const draft = mounted.state.question; const event = composerEvent(); mounted.state.composerKeydown(event); await flush();
      assert.equal(event.defaultPrevented, true, condition); assert.equal(keyboardWrites(env).length, 0, condition); assert.equal(mounted.state.question, draft, condition);
    } finally {mounted?.unmount(); env.restore();}
  }
});

test('assistant held Enter never automatically replays a failed question', async () => {
  const env = environment((path, init) => path === '/api/chat' && init.method === 'POST' ? json({detail: 'Mock unavailable model'}, 503) : keyboardFixture(path, init)); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Assistant.vue'), {canAttach: false, canCapture: false}); await flush();
    mounted.state.question = '不要自动重试'; mounted.state.composerKeydown(composerEvent()); await flush();
    assert.equal(keyboardWrites(env).length, 1); assert.equal(mounted.state.busy, false); assert.equal(mounted.state.question, '不要自动重试');
    const repeated = composerEvent({repeat: true}); mounted.state.composerKeydown(repeated); await flush();
    assert.equal(repeated.defaultPrevented, true); assert.equal(keyboardWrites(env).length, 1); assert.equal(mounted.state.question, '不要自动重试');
  } finally {mounted?.unmount(); env.restore();}
});

test('the real initial template renders a public shell without waiting for any API', async () => {
  const env = environment(() => new Promise(() => {}));
  try {
    const loaded = await modules(); const App = await loaded.component('App.vue', true);
    const html = await renderToString(Vue.createSSRApp(App));
    assert.match(html, /临澜港/); assert.match(html, /登录分析台/); assert.match(html, /服务状态尚未确认/); assert.match(html, /重新检测服务/); assert.equal(env.calls.length, 0);
  } finally {env.restore();}
});

test('the real Records template shows unavailable data without opening its editor', async () => {
  const env = environment(() => new Promise(() => {}));
  try {
    const loaded = await modules(); const Records = await loaded.component('Records.vue', true);
    const html = await renderToString(Vue.createSSRApp(Records, {editable: false}));
    assert.match(html, /档案数据尚未加载/); assert.match(html, /档案数据暂不可用或尚在加载/);
    assert.doesNotMatch(html, /暂无人员档案/); assert.doesNotMatch(html, /modal-overlay/); assert.equal(env.calls.length, 0);
  } finally {env.restore();}
});

test('malformed realtime numbers are rejected before they reach dashboard renderers', async () => {
  const env = environment(path => path === '/_service/status' ? json(ready()) : path === '/api/me' ? json(user) : json([])); let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush();
    const source = env.events[0]; source.message({camera: {state: 'online', size: [1280, 720], fps: 'not-a-number', detections: [], faces: []}});
    assert.equal(source.closed, true); assert.equal(loaded.api.connection.lastEventAt, 0); assert.match(loaded.api.connection.notice, /格式异常/);
  } finally {mounted?.unmount(); env.restore();}
});

const accountRows = () => [
  {id: 'self-account', username: 'admin', role_id: 'administrator', enabled: true},
  {id: 'operator-a', username: 'Alice', role_id: 'operator', enabled: true},
  {id: 'operator-b', username: 'alicia', role_id: 'operator', enabled: false},
  {id: 'custom-account', username: 'ALICE_cargo', role_id: 'custom-reviewer', enabled: true},
];
const accountRoles = () => ({roles: [
  {id: 'administrator', name: '管理员', permissions: [], preset: true},
  {id: 'operator', name: '普通关员', permissions: [], preset: true},
  {id: 'custom-reviewer', name: '自定义复核员', permissions: ['alerts.read'], preset: false},
], permissions: {'alerts.read': '查看告警'}});
const accountProps = {audit: false, canAccounts: true, canRoles: true, currentUserId: 'self-account'};

test('account filters combine username, dynamic role and enabled state locally; reset restores all rows', async () => {
  const env = environment(path => path === '/api/roles' ? json(accountRoles()) : json(accountRows())); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Administration.vue'), accountProps); await flush();
    const state = mounted.state; assert.equal(state.filteredAccounts.length, 4); const requests = env.calls.length;
    Object.assign(state.accountFilters, {username: '  ALI  ', role_id: '', state: ''}); state.filterAccounts();
    assert.deepEqual(state.filteredAccounts.map(row => row.id), ['operator-a', 'operator-b', 'custom-account']);
    state.accountFilters.role_id = 'custom-reviewer'; state.filterAccounts();
    assert.deepEqual(state.filteredAccounts.map(row => row.id), ['custom-account']);
    Object.assign(state.accountFilters, {role_id: 'operator', state: 'disabled'}); state.filterAccounts();
    assert.deepEqual(state.filteredAccounts.map(row => row.id), ['operator-b']);
    state.accountFilters.state = 'enabled'; state.filterAccounts(); assert.deepEqual(state.filteredAccounts.map(row => row.id), ['operator-a']);
    state.accountFilters.username = 'not-present'; state.filterAccounts(); assert.equal(state.filteredAccounts.length, 0);
    state.resetAccountFilters(); assert.deepEqual({...state.accountFilters}, {username: '', role_id: '', state: ''}); assert.equal(state.filteredAccounts.length, 4);
    assert.equal(env.calls.length, requests, 'local filtering and reset must not refetch or write accounts');
  } finally {mounted?.unmount(); env.restore();}
});

test('current account cannot be disabled even by bypassing the checkbox; editing remains open', async () => {
  const env = environment(path => path === '/api/roles' ? json(accountRoles()) : json(accountRows())); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Administration.vue'), accountProps); await flush();
    mounted.state.editAccount(mounted.state.accounts[0]); assert.equal(mounted.state.editingSelf, true);
    mounted.state.accountForm.enabled = false; await mounted.state.save();
    assert.equal(mounted.state.error, '不能停用当前登录账号'); assert.equal(mounted.state.mode, 'account'); assert.equal(mounted.state.busy, false);
    assert.equal(env.calls.filter(call => call.init.method === 'PUT').length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('current account password changes and disabling another account remain allowed', async () => {
  const env = environment((path, init) => init.method === 'PUT' ? json({ok: true}) : path === '/api/roles' ? json(accountRoles()) : json(accountRows())); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Administration.vue'), accountProps); await flush();
    mounted.state.editAccount(mounted.state.accounts[0]); mounted.state.accountForm.password = 'fictional-new-password'; await mounted.state.save();
    let writes = env.calls.filter(call => call.init.method === 'PUT'); assert.equal(writes.length, 1); assert.equal(writes[0].path, '/api/accounts/self-account');
    assert.equal(JSON.parse(writes[0].init.body).password, 'fictional-new-password'); assert.equal(JSON.parse(writes[0].init.body).enabled, true);
    assert.equal(mounted.state.accountForm.password, ''); assert.equal(mounted.state.mode, null);
    mounted.state.editAccount(mounted.state.accounts[1]); assert.equal(mounted.state.editingSelf, false); mounted.state.accountForm.enabled = false; await mounted.state.save();
    writes = env.calls.filter(call => call.init.method === 'PUT'); assert.equal(writes.length, 2); assert.equal(writes[1].path, '/api/accounts/operator-a'); assert.equal(JSON.parse(writes[1].init.body).enabled, false);
  } finally {mounted?.unmount(); env.restore();}
});

test('account save shows backend self-disable 409 detail and preserves authentication', async () => {
  const env = environment((path, init) => init.method === 'PUT' ? json({detail: '不能停用当前登录账号'}, 409) : path === '/api/roles' ? json(accountRoles()) : json(accountRows())); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Administration.vue'), accountProps); await flush();
    mounted.state.editAccount(mounted.state.accounts[1]); mounted.state.accountForm.enabled = false; await mounted.state.save();
    assert.equal(mounted.state.error, '不能停用当前登录账号'); assert.equal(mounted.state.mode, 'account'); assert.equal(loaded.api.connection.auth, 'authenticated');
    assert.equal(env.calls.filter(call => call.init.method === 'PUT').length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('real account template shows IDs, dynamic role filters and self-disable help without blocking the password input', async () => {
  const env = environment(path => path === '/api/roles' ? json(accountRoles()) : json(accountRows()));
  try {
    const loaded = await modules(); authorize(loaded.api);
    const Administration = await loaded.component('Administration.vue', true, `
      import {onServerPrefetch} from 'vue'
      onServerPrefetch(async () => { await load(); editAccount(accounts.value[0]); })
    `);
    const html = await renderToString(Vue.createSSRApp(Administration, accountProps));
    assert.match(html, /账号 ID/); assert.match(html, /self-account/); assert.match(html, /当前账号/); assert.match(html, /自定义复核员/);
    assert.match(html, /筛选账号/); assert.match(html, /重置筛选/); assert.match(html, /aria-label="角色筛选"/); assert.match(html, /aria-label="启用状态"/);
    assert.match(html, /仍可在这里修改自己的密码/); assert.doesNotMatch(html, /创建时间/);
    const checkbox = html.match(/<input\b[^>]*type="checkbox"[^>]*>/)[0]; assert.match(checkbox, /disabled/); assert.match(checkbox, /aria-describedby="current-account-help"/);
    const password = html.match(/<input\b[^>]*type="password"[^>]*>/)[0]; assert.doesNotMatch(password, /disabled/);
  } finally {env.restore();}
});
