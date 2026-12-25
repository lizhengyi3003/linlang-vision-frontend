import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
function moduleURL(source, apiURL, cameraURL, personnelURL) {
  let code = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext}}).outputText;
  code = code.replace(/from\s*['"]vue['"]/g, 'from ' + JSON.stringify(vueURL));
  if (apiURL) code = code.replace(/from\s*['"]\.\/api['"]/g, 'from ' + JSON.stringify(apiURL));
  if (cameraURL) code = code.replace(/from\s*['"]\.\/camera['"]/g, 'from ' + JSON.stringify(cameraURL));
  if (personnelURL) code = code.replace(/from\s*['"]\.\/personnel['"]/g, 'from ' + JSON.stringify(personnelURL));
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
    return 'import ' + local + ' from ' + JSON.stringify(moduleURL(compiled.content, apiURL, cameraURL, personnelURL)) + ';';
  });
  code = code.replace(/import\s*\{([^}]+)\}\s*from\s*['"]lucide-vue-next['"];?/g,
    (_all, names) => 'const ' + names.split(',').map(x => x.trim()).filter(Boolean).map(x => x.split(/\s+as\s+/).at(-1) + ' = {render: () => null}').join(', ') + ';');
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + ++serial;
}
async function modules() {
  const apiURL = moduleURL(readFileSync(resolve(root, 'src/api.ts'), 'utf8'));
  const api = await import(apiURL);
  const cameraURL = moduleURL(readFileSync(resolve(root, 'src/camera.ts'), 'utf8'), apiURL);
  const personnelURL = moduleURL(readFileSync(resolve(root, 'src/personnel.ts'), 'utf8'), apiURL);
  const personnel = await import(personnelURL);
  return {api, cameraURL, personnel, async component(name, template = false, serverSetup = '') {
    const original = readFileSync(resolve(root, 'src', name), 'utf8');
    const source = serverSetup ? original.replace('</script>', serverSetup + '\n</script>') : original;
    const {descriptor} = parse(source, {filename: name});
    const compiled = compileScript(descriptor, {id: 'test-' + ++serial, inlineTemplate: template});
    const component = (await import(moduleURL(compiled.content, apiURL, cameraURL, personnelURL))).default;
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

test('live display tolerates missing scores and partial camera history without guessing identity or mode', async () => {
  const env = environment(() => json(ready()));
  try {
    const loaded = await modules(); authorize(loaded.api);
    const alert = {id: 'a1', code: 'A1', label: '候选项', score: null, identity_match: false, mode: 'unknown', state: 'pending', review_note: '', reviewed_at: null, created_at: 1000};
    const alertComponent = await loaded.component('Alerts.vue', true, `rows.value = [${JSON.stringify(alert)}, ${JSON.stringify({...alert, id: 'a0', code: 'A0', score: 0})}]; chosen.value = rows.value[0]`);
    let output = await renderToString(Vue.createSSRApp(alertComponent, {counts: {pending: 1, confirmed: 0, dismissed: 0}, canReview: true}));
    assert.ok(output.includes('—'), 'missing candidate score is shown as unavailable');
    assert.ok(output.includes('0.000'), 'a real zero score remains visible');
    assert.ok(!output.includes('相似度'), 'a non identity-match candidate is not called a similarity');

    const camera = {id: 'laptop', state: 'offline', size: [], faces: [], detections: [], last_session: null};
    const rows = [
      {id: 'missing', state: 'completed', created_at: 1000, metrics: {processed: 2}},
      {id: 'object', state: 'completed', created_at: 1000, metrics: {mode: 'object', processed: 4, fps: 0, dropped: 0, p95_ms: 0}},
      {id: 'unknown', state: 'completed', created_at: 1000, metrics: {mode: 'future-mode', processed: 1, fps: 1}},
    ];
    const control = {device: Vue.ref(''), devices: Vue.ref([]), active: Vue.ref(false), opening: Vue.ref(false), activeDeviceId: Vue.ref(''),
      streamState: Vue.ref(''), message: Vue.ref(''), start() {}, stop() {}, async selectDevice() {}, async refreshDevices() {return [];}};
    const dashboardComponent = await loaded.component('Dashboard.vue', true, `selection.value = 'history'; history.value = ${JSON.stringify(rows)}`);
    output = await renderToString(Vue.createSSRApp(dashboardComponent, {camera, counts: {pending: 0, confirmed: 0, dismissed: 0}, canPublish: false, canEnroll: false, liveFresh: true, control}));
    assert.ok(!output.includes('人脸识别'), 'missing or unknown mode is never guessed to be face');
    assert.ok(output.includes('物体识别') && output.includes('0 FPS') && output.includes('0 ms'), 'known mode and explicit zeros remain visible');
    assert.ok(output.includes('未知识别模式') && output.includes('P95 延迟') && output.includes('分析帧'), 'unknown modes and absent metrics are labeled without fabricated units');
    const liveComponent = await loaded.component('Dashboard.vue', true);
    output = await renderToString(Vue.createSSRApp(liveComponent, {camera: {...camera, state: 'online', mode: 'future-mode'}, counts: {pending: 0, confirmed: 0, dismissed: 0},
      canPublish: false, canEnroll: false, liveFresh: true, control}));
    assert.match(output, /metric-value[^>]*>—<small>FPS<\/small>/, 'missing live FPS remains unknown instead of becoming 0.0');
    output = await renderToString(Vue.createSSRApp(liveComponent, {camera: {...camera, state: 'awaiting_frame'}, counts: {pending: 0, confirmed: 0, dismissed: 0},
      canPublish: false, canEnroll: false, liveFresh: true, control}));
    assert.ok(output.includes('等待画面'), 'the backend awaiting_frame state has a readable label');

    const assistant = await loaded.component('Assistant.vue', true, `thread.value = [{id: 'fixture-chat', question: 'q', answer: 'a', created_at: 1000, results: [
      {tool: 'identify_face', faces: [{status: 'ok', message: '缺少分数'}, {status: 'ok', message: '真实零分', score: 0}]},
      {tool: 'query_records', records: [{code: 'A', label: '缺少分数', score: null}, {code: 'B', label: '真实零分', score: 0}]}
    ]}]`);
    output = await renderToString(Vue.createSSRApp(assistant, {canAttach: false, canCapture: false}));
    assert.ok(output.includes('缺少分数') && output.includes('真实零分'));
    assert.equal((output.match(/0\.000/g) ?? []).length, 2, 'assistant preserves finite zero scores on both result forms');
  } finally {env.restore();}
});

test('alert review sends the selected alert revision as its compare-and-swap expectation', async () => {
  let selected;
  const env = environment((path, init) => path.startsWith('/api/alerts/') && path.endsWith('/review')
    ? json(selected = {...JSON.parse(init.body), id: 'alert-revision', revision: 8, state: JSON.parse(init.body).state}) : json([]));
  let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api);
    mounted = mount(await loaded.component('Alerts.vue'), {counts: {pending: 1, confirmed: 0, dismissed: 0}, canReview: true});
    mounted.state.chosen = {id: 'alert-revision', code: 'A-1', label: '合成候选', score: null, camera_id: 'fixture', revision: 7,
      mode: 'unknown', state: 'pending', review_note: '', reviewed_at: null, created_at: 1000};
    await mounted.state.review('confirmed'); await flush();
    const request = env.calls.find(call => call.path === '/api/alerts/alert-revision/review');
    assert.ok(request, 'review request reaches the selected alert endpoint');
    assert.equal(request.init.method, 'PUT');
    assert.deepEqual(JSON.parse(request.init.body), {state: 'confirmed', note: '', revision: 7});
  } finally {mounted?.unmount(); env.restore();}
});

const reviewRow = (id, changes = {}) => ({id, code: id, label: '合成告警', mode: 'unknown', state: 'pending',
  revision: 7, review_note: '', created_at: 1000, ...changes});
const reviewCounts = {pending: 2, confirmed: 0, dismissed: 0};
const reviewed = (id, note = '') => reviewRow(id, {state: 'confirmed', revision: 8, review_note: note});

async function reviewFixture(put) {
  const env = environment((path, init) => init.method === 'PUT' ? put(path, JSON.parse(init.body)) : json([]));
  const loaded = await modules(); authorize(loaded.api);
  const Alerts = await loaded.component('Alerts.vue'), allowed = Vue.ref(true), child = Vue.ref();
  const mounted = mount({setup: () => () => Vue.h(Alerts, {ref: child, counts: reviewCounts, canReview: allowed.value})});
  await flush();
  return {state: child.value.$.setupState, allowed, unmount: mounted.unmount,
    puts: () => env.calls.filter(call => call.init.method === 'PUT'),
    reads: () => env.calls.filter(call => call.path.startsWith('/api/alerts?')).length,
    restore() {if (child.value) mounted.unmount(); env.restore();}};
}

test('alert review counts raw Unicode code points and rejects invalid notes without truncation or PUT', async () => {
  const f = await reviewFixture((_path, body) => json(reviewed('a', body.note.trim())));
  try {
    const s = f.state;
    s.select(reviewRow('a'));
    for (const invalid of ['字'.repeat(501), '🌊'.repeat(500) + ' ', '甲\n乙', '甲\u0000乙', '甲\u001f乙', '甲\ud800']) {
      s.note = invalid;
      await s.review('confirmed');
      assert.equal(f.puts().length, 0);
      assert.equal(s.note, invalid);
    }
    const valid = '\n' + '🌊'.repeat(496) + '\t甲\n';
    s.note = valid;
    await s.review('confirmed');
    assert.deepEqual(f.puts().map(call => JSON.parse(call.init.body)), [{state: 'confirmed', note: valid, revision: 7}]);
    assert.equal(s.chosen.state, 'confirmed');
    assert.equal(s.note, valid.trim());
  } finally {f.restore();}
});

test('alert review renders actionable note errors and preserves the entire read-only historical note', async () => {
  const env = environment(() => json([]));
  try {
    const loaded = await modules(); authorize(loaded.api);
    async function render(note, state = 'pending') {
      const row = reviewRow('a', {review_note: note, state});
      const Alerts = await loaded.component('Alerts.vue', true, 'select(' + JSON.stringify(row) + ')');
      return renderToString(Vue.createSSRApp(Alerts, {counts: reviewCounts, canReview: true}));
    }
    const long = '🌊'.repeat(501);
    const full = await render('🌊'.repeat(500));
    assert.match(full, /500 \/ 500/);
    assert.doesNotMatch(full, /role="alert"/);
    const invalid = await render(long);
    assert.doesNotMatch(invalid, /maxlength=/i);
    assert.match(invalid, /role="alert"[^>]*>[^<]*500/);
    assert.match(invalid, new RegExp(long));
    assert.match(await render('甲\n乙'), /role="alert"[^>]*>[^<]*换行/);
    const history = await render(long, 'confirmed');
    assert.match(history, /<textarea[^>]*disabled/);
    assert.match(history, new RegExp(long));
    assert.doesNotMatch(history, /role="alert"|确认候选/);
  } finally {env.restore();}
});

test('alert review guards permission, pending state, valid revision and duplicate writes per alert', async () => {
  const first = deferred(), second = deferred();
  let hold = false;
  const f = await reviewFixture(path => !hold ? json({}, 422) : path.endsWith('/a/review') ? first.promise : second.promise);
  try {
    const s = f.state;
    for (const changes of [{revision: undefined}, {revision: 0}, {revision: 1.5}, {state: 'dismissed'}, {id: ''}]) {
      s.select(reviewRow('a', changes)); await s.review('confirmed');
    }
    s.select(reviewRow('a')); await s.review('pending');
    s.rows = [reviewed('a')]; await s.review('confirmed'); s.rows = [];
    f.allowed.value = false; await flush();
    s.select(reviewRow('a')); await s.review('confirmed');
    assert.equal(f.puts().length, 0);
    f.allowed.value = true; await flush(); hold = true;
    s.select(reviewRow('a')); const a = s.review('confirmed');
    void s.review('dismissed');
    s.select(null); s.select(reviewRow('a')); void s.review('confirmed');
    assert.equal(f.puts().length, 1);
    s.select(reviewRow('b')); s.note = '乙的备注'; const b = s.review('dismissed');
    first.resolve(json(reviewed('a'))); await a;
    assert.equal(s.chosen.id, 'b'); assert.equal(s.note, '乙的备注'); assert.equal(s.busy, true);
    assert.equal(f.reads(), 2, 'late success still refreshes the list');
    second.resolve(json({...reviewed('b', '乙的备注'), state: 'dismissed'})); await b;
    assert.equal(s.chosen.state, 'dismissed'); assert.equal(s.busy, false);
    assert.equal(f.puts().length, 2); assert.equal(f.reads(), 3);
  } finally {f.restore();}
});

test('alert review never reopens a closed dialog or replaces the draft or error of a reopened alert', async () => {
  const first = deferred(), second = deferred(), third = deferred();
  const pending = [first, second, third];
  const f = await reviewFixture(() => pending.shift().promise);
  try {
    const s = f.state, a = reviewRow('a');
    s.select(a); const closed = s.review('confirmed'); s.select(null);
    first.resolve(json(reviewed('a'))); await closed;
    assert.equal(s.chosen, null); assert.equal(f.reads(), 2);
    const b = reviewRow('b');
    s.select(b); const old = s.review('confirmed'); s.select(null); s.select(b);
    second.resolve(json({detail: '旧窗口的失败'}, 409)); await old;
    assert.equal(s.chosen.id, 'b'); assert.equal(s.note, ''); assert.equal(s.error, '', 'same row and draft, different dialog');
    s.note = '新草稿';
    const again = s.review('confirmed'); s.select(null); s.select(b); s.note = '保留本次输入';
    third.resolve(json(reviewed('b', '新草稿'))); await again;
    assert.equal(s.chosen.state, 'pending'); assert.equal(s.note, '保留本次输入'); assert.equal(f.reads(), 3);
  } finally {f.restore();}
});

test('alert review list refresh cannot erase a newer dialog error, and a stale revision cannot replace the target', async () => {
  const first = deferred();
  const f = await reviewFixture(path => path.endsWith('/a/review') ? first.promise
    : path.endsWith('/b/review') ? json({detail: '本次复核冲突'}, 409) : json(reviewed('c')));
  try {
    const s = f.state;
    s.select(reviewRow('a')); const old = s.review('confirmed');
    s.select(reviewRow('b')); await s.review('confirmed');
    assert.equal(s.error, '本次复核冲突');
    first.resolve(json(reviewed('a'))); await old;
    assert.equal(s.error, '本次复核冲突'); assert.equal(s.chosen.id, 'b');
    s.select(reviewRow('c')); const changed = s.review('confirmed');
    s.chosen.revision = 9; await changed;
    assert.equal(s.chosen.revision, 9); assert.equal(s.chosen.state, 'pending');
  } finally {f.restore();}
});

test('alert review ignores a mismatched response and retired permission or component', async () => {
  const late = deferred(), gone = deferred();
  const f = await reviewFixture(path => path.endsWith('/a/review') ? json(reviewed('other'))
    : path.endsWith('/b/review') ? late.promise : gone.promise);
  try {
    const s = f.state;
    s.select(reviewRow('a')); await s.review('confirmed');
    assert.equal(s.chosen.id, 'a'); assert.equal(s.chosen.state, 'pending'); assert.ok(s.error);
    s.select(reviewRow('b')); const blocked = s.review('confirmed');
    f.allowed.value = false; await flush(); f.allowed.value = true; await flush();
    late.resolve(json(reviewed('b'))); await blocked;
    assert.notEqual(s.chosen?.state, 'confirmed');
    s.select(reviewRow('c')); const retired = s.review('confirmed');
    const reads = f.reads(); f.unmount();
    gone.resolve(json(reviewed('c'))); await retired;
    assert.equal(f.reads(), reads); assert.notEqual(s.chosen?.state, 'confirmed');
  } finally {f.restore();}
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

test('cold public shell renders navigation, useful module cards and unknown status with no invented identity or counts', async () => {
  const env = environment(() => {throw new Error('SSR must not request anything');});
  try {
    location.hash = '';
    const loaded = await modules(), App = await loaded.component('App.vue', true);
    const html = await renderToString(Vue.createSSRApp(App));
    assert.match(html, /class="shell/);
    assert.match(html, /aria-label="主菜单"/);
    assert.match(html, /data-public-module="records"/);
    assert.match(html, /data-public-module="assistant"/);
    assert.match(html, /data-public-module="office"/);
    assert.match(html, /登录后核验权限/);
    assert.match(html, /登录分析台/);
    assert.doesNotMatch(html, /data-metric=|test-admin|服务已恢复|class="service-cover"/);
    assert.equal(env.calls.length, 0);
  } finally {env.restore();}
});

test('offline public navigation and repeated module selection only probe status without any business write or media', async () => {
  const env = environment(path => path === '/_service/status' ? json(offline()) : Promise.reject(new Error('business must remain idle')));
  let mounted;
  try {
    const loaded = await modules();
    mounted = mount(await loaded.component('App.vue'));
    await flush();
    for (const target of ['records', 'assistant', 'screening-history', 'office', 'home']) {
      mounted.state.navigate(target); await flush();
      assert.equal(mounted.state.navState.accepted.hash, '#' + target);
    }
    assert.equal(mounted.state.user, null); assert.equal(loaded.api.connection.auth, 'unknown');
    assert.ok(env.calls.length); assert.ok(env.calls.every(call => call.path === '/_service/status'));
    assert.equal(env.events.length, 0); assert.equal(env.sockets.length, 0); assert.equal(env.mediaRequests.length, 0);
  } finally {mounted?.unmount(); env.restore();}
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

test('another account password changes and disabling another account remain allowed', async () => {
  const env = environment((path, init) => init.method === 'PUT' ? json({ok: true}) : path === '/api/roles' ? json(accountRoles()) : json(accountRows())); let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Administration.vue'), accountProps); await flush();
    mounted.state.editAccount(mounted.state.accounts[1]); mounted.state.accountForm.password = 'fictional-new-password'; await mounted.state.save();
    let writes = env.calls.filter(call => call.init.method === 'PUT'); assert.equal(writes.length, 1); assert.equal(writes[0].path, '/api/accounts/operator-a');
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

test('real account template shows IDs and dynamic filters while blocking self-disable and self-reset', async () => {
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
    assert.match(html, /不能在这里停用当前登录账号或重置自己的密码/); assert.doesNotMatch(html, /创建时间/);
    const checkbox = html.match(/<input\b[^>]*type="checkbox"[^>]*>/)[0]; assert.match(checkbox, /disabled/); assert.match(checkbox, /aria-describedby="current-account-help"/);
    const password = html.match(/<input\b[^>]*type="password"[^>]*>/)[0]; assert.match(password, /disabled/);
  } finally {env.restore();}
});

const nativeAccountRoles = () => ({roles:[
  {id:'admin',name:'管理员',permissions:['accounts.manage'],preset:true},
  {id:'officer',name:'普通关员',permissions:['alerts.read'],preset:true},
],permissions:{'accounts.manage':'管理账号','alerts.read':'查看告警'}});
const nativeAccountRows = () => [{id:'1',username:'admin',role_id:'admin',enabled:true},
  {id:'2',username:'officer',role_id:'officer',enabled:true}];
const nativeAccountProps = {audit:false,canAccounts:true,canRoles:false,currentUserId:'1'};

test('app-native account default is a returned officer role and disabled creation remains disabled', async () => {
  const env=environment((path,init)=>init.method==='POST'?json({...JSON.parse(init.body),id:'3'},201):path==='/api/roles'?json(nativeAccountRoles()):json(nativeAccountRows()));let mounted;
  try{
    const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
    mounted.state.editAccount();assert.equal(mounted.state.accountForm.role_id,'officer');
    const password = randomUUID();
    Object.assign(mounted.state.accountForm,{username:'new-officer',password,enabled:false});await mounted.state.save();
    const write=env.calls.find(c=>c.init.method==='POST');assert.ok(write);assert.deepEqual(JSON.parse(write.init.body),{username:'new-officer',role_id:'officer',enabled:false,password});
    assert.equal(mounted.state.mode,null);assert.equal(mounted.state.accountForm.password,'');
  }finally{mounted?.unmount();env.restore();}
});

test('app-native creation rejects absent empty malformed duplicate or failed roles without fabricating an operator', async () => {
  for(const response of [{},{roles:[],permissions:{}},{roles:[{id:'officer'}],permissions:{}},
    {...nativeAccountRoles(),roles:[nativeAccountRoles().roles[1],nativeAccountRoles().roles[1]]},null]){
    const env=environment(path=>path==='/api/roles'?(response===null?json({detail:'roles unavailable'},503):json(response)):json(nativeAccountRows()));let mounted;
    try{
      const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
      mounted.state.editAccount();Object.assign(mounted.state.accountForm,{username:'invalid-role',password:randomUUID(),role_id:'operator'});await mounted.state.save();
      assert.equal(env.calls.filter(c=>c.init.method==='POST').length,0);assert.ok(mounted.state.error);assert.equal(mounted.state.accounts.length,0);
    }finally{mounted?.unmount();env.restore();}
  }
});

test('app-native account rejects self-password reset programmatically and omits blank edit passwords', async () => {
  const env=environment((path,init)=>init.method==='PUT'?json(nativeAccountRows()[1]):path==='/api/roles'?json(nativeAccountRoles()):json(nativeAccountRows()));let mounted;
  try{
    const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
    mounted.state.editAccount(mounted.state.accounts[0]);mounted.state.accountForm.password=randomUUID();await mounted.state.save();
    assert.equal(env.calls.filter(c=>c.init.method==='PUT').length,0);assert.match(mounted.state.error,/重置自己的密码/);
    mounted.state.editAccount(mounted.state.accounts[1]);assert.equal(mounted.state.accountForm.password,'');await mounted.state.save();
    const write=env.calls.find(c=>c.init.method==='PUT');assert.equal(write.path,'/api/accounts/2');assert.ok(!Object.hasOwn(JSON.parse(write.init.body),'password'));
    assert.equal(JSON.parse(write.init.body).username,'officer');
  }finally{mounted?.unmount();env.restore();}
});

test('app-native default never aliases a role and forged account or preset-role writes are blocked', async () => {
  const env=environment(path=>path==='/api/roles'?json({roles:[nativeAccountRoles().roles[0]],permissions:{}}):json(nativeAccountRows()));let mounted;
  try{
    const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
    mounted.state.editAccount();assert.equal(mounted.state.accountForm.role_id,'admin');mounted.state.accountForm.role_id='operator';await mounted.state.save();
    assert.equal(env.calls.filter(c=>c.init.method==='POST').length,0);
    mounted.state.editRole();mounted.state.mode='role';mounted.state.roleForm.name='forged';await mounted.state.save();
    assert.equal(env.calls.filter(c=>c.init.method==='POST'||c.init.method==='PUT').length,0);
  }finally{mounted?.unmount();env.restore();}
});

test('app-native preset description and unavailable roles are honest in the real account template', async () => {
  for(const roles of [nativeAccountRoles(),{roles:[],permissions:{}}]){
    const env=environment(path=>path==='/api/roles'?json(roles):json(nativeAccountRows()));
    try{
      const loaded=await modules();authorize(loaded.api);const Admin=await loaded.component('Administration.vue',true,`import {onServerPrefetch} from 'vue'; onServerPrefetch(load)`);
      const html=await renderToString(Vue.createSSRApp(Admin,nativeAccountProps));
      if(roles.roles.length){assert.match(html,/固定预置角色/);assert.doesNotMatch(html,/为自定义角色选择/);assert.doesNotMatch(html,/新建角色/);}
      else{assert.match(html,/角色列表尚未成功加载或没有可用角色/);assert.match(html,/<button[^>]*disabled[^>]*>[\s\S]*?新建账号/);assert.doesNotMatch(html,/显示 0 \/ 0 个账号/);}
    }finally{env.restore();}
  }
});

test('app-native account saves are single-flight and late closed-editor success or failure cannot overwrite a new draft', async () => {
  for(const failure of [false,true]){
    const pending=deferred();const env=environment((path,init)=>init.method==='PUT'?pending.promise:path==='/api/roles'?json(nativeAccountRoles()):json(nativeAccountRows()));let mounted;
    try{
      const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
      mounted.state.editAccount(mounted.state.accounts[1]);mounted.state.accountForm.enabled=false;const saving=mounted.state.save();await flush();const duplicate=mounted.state.save();await flush();
      assert.equal(env.calls.filter(c=>c.init.method==='PUT').length,1);
      const draftPassword = randomUUID();
      mounted.state.closeEditor();mounted.state.editAccount();Object.assign(mounted.state.accountForm,{username:'new-draft',password:draftPassword});
      pending.resolve(failure?json({detail:'old write failed'},409):json(nativeAccountRows()[1]));await Promise.all([saving,duplicate]);await flush();
      assert.equal(mounted.state.mode,'account');assert.equal(mounted.state.accountForm.username,'new-draft');assert.equal(mounted.state.accountForm.password,draftPassword);assert.equal(mounted.state.error,'');
    }finally{mounted?.unmount();env.restore();}
  }
});

test('app-native account actor switch retires old reads and writes without leaking drafts or clearing new busy state', async () => {
  const oldLoad=deferred(),newLoad=deferred(),write=deferred();let roleReads=0;
  const env=environment((path,init)=>init.method==='PUT'?write.promise:path==='/api/roles'?(++roleReads===1?json(nativeAccountRoles()):roleReads===2?oldLoad.promise:newLoad.promise):json(nativeAccountRows()));let mounted;
  try{
    const loaded=await modules();authorize(loaded.api);const Admin=await loaded.component('Administration.vue');const props=Vue.reactive({...nativeAccountProps});let child;
    mounted=mount({render:()=>Vue.h(Admin,{...props,ref:value=>{child=value;}})});await flush();
    const state=()=>child.$.setupState;state().editAccount(state().accounts[1]);state().accountForm.password=randomUUID();const saving=state().save();await flush();
    props.currentUserId='9';await flush();assert.equal(state().mode,null);assert.equal(state().accountForm.password,'');assert.equal(state().accounts.length,0);assert.equal(state().busy,false);
    props.currentUserId='10';await flush();newLoad.resolve(json(nativeAccountRoles()));await flush();
    oldLoad.resolve(json({detail:'old actor error'},403));write.resolve(json({detail:'old actor write'},409));await saving;await flush();
    assert.equal(state().error,'');assert.deepEqual(state().roles.map(r=>r.id),['admin','officer']);assert.equal(state().accountForm.password,'');
    props.canAccounts=false;props.canRoles=false;await flush();state().mode='account';Object.assign(state().accountForm,{role_id:'officer',username:'forged',password:randomUUID()});await state().save();
    assert.equal(env.calls.filter(c=>c.init.method==='POST').length,0);
  }finally{mounted?.unmount();env.restore();}
});

test('app-native late old account finally cannot retire a new actor write or publish old errors', async () => {
  const first=deferred(),second=deferred();let writes=0;
  const env=environment((path,init)=>init.method==='PUT'?(++writes===1?first.promise:second.promise):path==='/api/roles'?json(nativeAccountRoles()):json(nativeAccountRows()));let mounted;
  try{
    const loaded=await modules();authorize(loaded.api);const Admin=await loaded.component('Administration.vue');const props=Vue.reactive({...nativeAccountProps});let child;
    mounted=mount({render:()=>Vue.h(Admin,{...props,ref:value=>{child=value;}})});await flush();const s=()=>child.$.setupState;
    s().editAccount(s().accounts[1]);s().accountForm.password=randomUUID();const old=s().save();await flush();
    const newPassword = randomUUID();
    props.currentUserId='9';await flush();s().editAccount(s().accounts[1]);s().accountForm.password=newPassword;const current=s().save();await flush();
    assert.equal(s().busy,true);first.resolve(json({detail:'old actor error'},409));await old;await flush();
    assert.equal(s().busy,true);assert.equal(s().accountForm.password,newPassword);assert.equal(s().error,'');assert.equal(s().mode,'account');
    second.resolve(json(nativeAccountRows()[1]));await current;await flush();assert.equal(s().busy,false);assert.equal(s().accountForm.password,'');assert.equal(s().mode,null);
  }finally{mounted?.unmount();env.restore();}
});

test('app-native account disposal and same-account auth loss clear secret drafts and ignore late responses', async () => {
  for(const dispose of [false,true]){
    const pending=deferred();const env=environment((path,init)=>init.method==='PUT'?pending.promise:path==='/api/roles'?json(nativeAccountRoles()):json(nativeAccountRows()));let mounted;
    try{
      const loaded=await modules();authorize(loaded.api);mounted=mount(await loaded.component('Administration.vue'),nativeAccountProps);await flush();
      const s=mounted.state;s.editAccount(s.accounts[1]);s.accountForm.password=randomUUID();const saving=s.save();await flush();
      if(dispose){mounted.unmount();mounted=null;}else loaded.api.setAuthentication('forbidden');await flush();
      assert.equal(s.accountForm.password,'');pending.resolve(json({detail:'late failure'},409));await saving;await flush();
      assert.equal(s.accountForm.password,'');assert.equal(s.error,'');if(!dispose){assert.equal(s.accounts.length,0);assert.equal(s.mode,null);}
    }finally{mounted?.unmount();env.restore();}
  }
});

function classificationDictionaries() {
  const term = (kind, id, name, overrides = {}) => ({id, kind, name, parent_id: null, enabled: true, selectable: true, ...overrides});
  return {
    person_type: [term('person_type', 'type-internal', '编内'), term('person_type', 'type-visitor', '临时来访')],
    department: [term('department', 'department-root', '工程部'), term('department', 'department-team', '平台组', {parent_id: 'department-root'}), term('department', 'department-old', '旧部门', {enabled: false, selectable: false}), term('department', 'department-child-old', '旧部门子组', {parent_id: 'department-old', selectable: false})],
    position: [term('position', 'position-manager', '项目经理'), term('position', 'position-old', '旧岗位', {enabled: false, selectable: false})],
    tag: [term('tag', 'tag-a', '项目甲'), term('tag', 'tag-b', '主管'), term('tag', 'tag-old', '旧标签', {enabled: false, selectable: false})],
  };
}
function classificationProfile(overrides = {}, dictionaries = classificationDictionaries()) {
  const item = {external_code: null, person_type_id: null, department_id: null, position_id: null, tag_ids: [], ...overrides};
  for (const kind of ['person_type', 'department', 'position']) item[kind] = dictionaries[kind].find(term => term.id === item[kind + '_id']) ?? null;
  item.tags = item.tag_ids.map(id => dictionaries.tag.find(term => term.id === id)).filter(Boolean); return item;
}
function classificationRecord(id = 'subject-a', profile = classificationProfile()) {
  return {id, code: 'P-' + id, label: '合成人员 ' + id, mode: 'face', notes: '', enabled: true, personnel: profile, active_revision: null, updated_at: 1000};
}
function classificationResponse(path, init, dictionaries, records) {
  const url = new URL(path, 'https://fixture.invalid');
  if (url.pathname === '/_service/status') return json(ready());
  if (url.pathname === '/api/personnel/dictionaries') return json(dictionaries);
  if (url.pathname === '/api/subjects' && (!init.method || init.method === 'GET')) return json(records);
  const item = records.find(row => url.pathname === '/api/subjects/' + row.id);
  if (item) return json({...item, photos: [], jobs: [], photo_limit: 500, batch_limit: 5});
  return json({});
}
const businessWrites = env => env.calls.filter(call => !['GET', 'HEAD'].includes(call.init.method ?? 'GET'));
const allNodes = node => [node, ...(node.children ?? []).flatMap(allNodes)];

test('personnel form defaults to server-generated code and preserves stable IDs independently of duplicate reference numbers', async () => {
  const env = environment(() => json({}));
  try {
    const {personnel} = await modules(); const fresh = personnel.newSubjectDraft(); fresh.label = '  合成姓名  ';
    const payload = personnel.subjectPayload(fresh, false, true);
    assert.equal(payload.label, '合成姓名'); assert.equal(Object.hasOwn(payload, 'code'), false); assert.deepEqual(payload.personnel, personnel.emptyPersonnel());
    fresh.code = 'LEGACY_1'; assert.equal(personnel.subjectPayload(fresh, false, true).code, 'LEGACY_1');
    fresh.code = 'bad code'; assert.throws(() => personnel.subjectPayload(fresh, false, true), /自定义编号/);
    const original = classificationRecord('internal-id', classificationProfile({external_code: 'DUPLICATE', position_id: 'position-old', tag_ids: ['tag-old']}));
    const form = personnel.newSubjectDraft(original); form.label = '更新显示名'; form.personnel.external_code = ' DUPLICATE ';
    const update = personnel.subjectPayload(form, true, true);
    assert.equal(Object.hasOwn(update, 'id'), false); assert.equal(Object.hasOwn(update, 'code'), false); assert.equal(Object.hasOwn(update, 'originalPersonnel'), false);
    assert.equal(update.personnel.external_code, 'DUPLICATE'); assert.equal(update.personnel.position_id, 'position-old'); assert.deepEqual(update.personnel.tag_ids, ['tag-old']);
    form.personnel.tag_ids.push('tag-a'); assert.deepEqual(original.personnel.tag_ids, ['tag-old']); assert.deepEqual(form.originalPersonnel.tag_ids, ['tag-old']);
  } finally {env.restore();}
});

test('personnel payload blocks dictionary failure and silent face-to-object data loss; clearing is explicit', async () => {
  const env = environment(() => json({}));
  try {
    const {personnel} = await modules(); const form = personnel.newSubjectDraft(classificationRecord('stable', classificationProfile({department_id: 'department-old', external_code: 'REF'})));
    assert.throws(() => personnel.subjectPayload(form, true, false), /保护原分类/); form.clearPersonnel = true;
    assert.throws(() => personnel.subjectPayload(form, true, false), /保护原分类/, 'even a clear checkbox cannot bypass unconfirmed dictionary state');
    assert.equal(personnel.subjectPayload(form, true, true).personnel, null);
    form.clearPersonnel = false; form.mode = 'object'; assert.throws(() => personnel.subjectPayload(form, true, true), /明确确认/);
    form.clearPersonnel = true; assert.equal(personnel.subjectPayload(form, true, true).personnel, null);
    const object = personnel.newSubjectDraft(undefined, 'object'); object.label = '合成物体'; assert.equal(personnel.subjectPayload(object, false, false).personnel, null);
    assert.throws(() => personnel.newSubjectDraft({...classificationRecord(), personnel: {tag_ids: 'malformed'}}), /响应格式无效/);
  } finally {env.restore();}
});

test('personnel input bounds reject oversized names, notes, reference numbers and tag sets before any write', async () => {
  const env = environment(() => json({}));
  try {
    const {personnel} = await modules();
    for (const [change, hint] of [
      [form => {form.label = '名'.repeat(81);}, /1–80/], [form => {form.notes = 'x'.repeat(2001);}, /2000/],
      [form => {form.personnel.external_code = 'x'.repeat(81);}, /80/], [form => {form.personnel.tag_ids = Array.from({length: 21}, (_, i) => 'tag-' + i);}, /20/],
      [form => {form.personnel.tag_ids = ['tag-a', 'tag-a'];}, /不同标签/],
    ]) {const form = personnel.newSubjectDraft(); form.label = '有效名'; change(form); assert.throws(() => personnel.subjectPayload(form, false, true), hint);}
    assert.equal(businessWrites(env).length, 0);
  } finally {env.restore();}
});

test('personnel dictionaries validate all dimensions and retain data while a refresh fails', async () => {
  const dictionaries = classificationDictionaries(); let malformed = false, mounted, store;
  const env = environment(() => json(malformed ? {...dictionaries, position: {}} : dictionaries));
  try {
    const loaded = await modules(); authorize(loaded.api);
    mounted = mount({setup() {store = loaded.personnel.usePersonnelDictionaries(); return {};}, render: () => null}); await flush();
    assert.equal(store.ready.value, true); assert.equal(store.data.value.position[1].id, 'position-old');
    malformed = true; await store.load(true); assert.equal(store.ready.value, false); assert.equal(store.stale.value, true);
    assert.equal(store.data.value.position[1].id, 'position-old'); assert.match(store.error.value, /响应不完整/);
    for (const value of [[], {}, {...dictionaries, tag: [{id: 'bad'}]}]) assert.throws(() => loaded.personnel.parseDictionaries(value), /格式|不完整/);
  } finally {mounted?.unmount(); env.restore();}
});

test('personnel dictionary reads coalesce and late/hidden/offline results cannot overwrite a newer generation', async () => {
  const old = deferred(), newer = deferred(); let requests = 0, mounted, store;
  const env = environment(() => ++requests === 1 ? old.promise : requests === 2 ? newer.promise : json(classificationDictionaries()));
  try {
    const loaded = await modules(); authorize(loaded.api);
    mounted = mount({setup() {store = loaded.personnel.usePersonnelDictionaries(); return {};}, render: () => null});
    const first = store.load(); assert.equal(first, store.load()); assert.equal(requests, 1);
    const second = store.load(true); const current = classificationDictionaries(); current.position[0].name = '新岗位'; newer.resolve(json(current)); await second;
    old.resolve(json(classificationDictionaries())); await first; assert.equal(store.data.value.position[0].name, '新岗位');
    loaded.api.connection.visible = false; const count = requests; await store.load(true); await env.clock.advance(30000);
    assert.equal(requests, count); assert.equal(store.ready.value, false);
    loaded.api.connection.phase = 'offline'; loaded.api.connection.visible = true; await store.load(); assert.equal(requests, count);
  } finally {mounted?.unmount(); env.restore();}
});

test('Records creates a person with an omitted system code and complete metadata from the shared contract', async () => {
  const dictionaries = classificationDictionaries(), records = []; let mounted;
  const env = environment((path, init) => {
    if (path === '/api/subjects' && init.method === 'POST') {const body = JSON.parse(init.body); const item = {...classificationRecord('auto-id', classificationProfile(body.personnel)), ...body, code: 'P-AUTOGENERATED'}; item.personnel = classificationProfile(body.personnel); records.push(item); return json(item, 201);}
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(); mounted.state.form.label = '合成人员'; mounted.state.form.personnel.person_type_id = 'type-internal'; mounted.state.form.personnel.department_id = 'department-team';
    mounted.state.form.personnel.position_id = 'position-manager'; mounted.state.form.personnel.tag_ids = ['tag-a']; mounted.state.save(); await flush();
    const writes = businessWrites(env); assert.equal(writes.length, 1); const body = JSON.parse(writes[0].init.body);
    assert.equal(Object.hasOwn(body, 'code'), false); assert.equal(body.personnel.department_id, 'department-team'); assert.equal(body.personnel.position_id, 'position-manager');
    assert.deepEqual(body.personnel.tag_ids, ['tag-a']); assert.equal(mounted.state.selected, 'auto-id'); assert.equal(mounted.state.detail.code, 'P-AUTOGENERATED');
  } finally {mounted?.unmount(); env.restore();}
});

test('Records saves to the frozen internal ID, not selection changes or a duplicated external_code', async () => {
  const dictionaries = classificationDictionaries(), profile = classificationProfile({external_code: 'SHARED-REF', position_id: 'position-old', tag_ids: ['tag-old']});
  const records = [classificationRecord('subject-a', profile), classificationRecord('subject-b', profile)]; let mounted;
  const env = environment((path, init) => {
    if (init.method === 'PUT') {const index = records.findIndex(row => path === '/api/subjects/' + row.id); assert.ok(index >= 0); const body = JSON.parse(init.body); records[index] = {...records[index], ...body, personnel: classificationProfile(body.personnel)}; return json(records[index]);}
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(mounted.state.detail); mounted.state.form.label = '只编辑甲'; mounted.state.choose('subject-b'); await flush();
    mounted.state.save(); await flush();
    const write = businessWrites(env)[0]; assert.equal(write.path, '/api/subjects/subject-a'); const body = JSON.parse(write.init.body);
    assert.equal(body.personnel.external_code, 'SHARED-REF'); assert.equal(body.personnel.position_id, 'position-old'); assert.deepEqual(body.personnel.tag_ids, ['tag-old']);
    assert.equal(Object.hasOwn(body, 'code'), false); assert.notEqual(records[1].label, '只编辑甲'); assert.equal(mounted.state.selected, 'subject-b');
  } finally {mounted?.unmount(); env.restore();}
});

test('Records never replaces existing classification with empty defaults when dictionary loading fails', async () => {
  const dictionaries = classificationDictionaries(), original = classificationProfile({department_id: 'department-old', tag_ids: ['tag-old'], external_code: 'REF'}), records = [classificationRecord('protected', original)]; let mounted;
  const env = environment((path, init) => path === '/api/personnel/dictionaries' ? json({detail: '字典暂不可用'}, 503) : classificationResponse(path, init, dictionaries, records));
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(mounted.state.detail); mounted.state.form.label = '等待保存'; mounted.state.save(); await flush();
    assert.equal(businessWrites(env).length, 0); assert.equal(mounted.state.mode, 'edit'); assert.match(mounted.state.error, /保护原分类/);
    assert.equal(mounted.state.form.personnel.department_id, 'department-old'); assert.deepEqual(mounted.state.form.personnel.tag_ids, ['tag-old']);
    assert.deepEqual(records[0].personnel, original); assert.equal(loaded.api.connection.auth, 'authenticated');
    mounted.state.form.clearPersonnel = true; mounted.state.save(); await flush(); assert.equal(businessWrites(env).length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('Records delayed save confirmation cannot replace a newer filtered selection or close a newer editor', async () => {
  const dictionaries = classificationDictionaries(), records = [classificationRecord('subject-a'), classificationRecord('subject-b')], pending = deferred(); let mounted;
  const env = environment((path, init) => {
    if (init.method === 'PUT') return pending.promise;
    if (path.startsWith('/api/subjects?')) return json([records[1]]);
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(mounted.state.detail); mounted.state.form.label = '甲已保存'; mounted.state.save(); await flush();
    mounted.state.mode = null; mounted.state.filters.q = 'subject-b'; mounted.state.applyFilters(); await flush();
    assert.equal(mounted.state.selected, 'subject-b'); mounted.state.edit(mounted.state.detail); mounted.state.form.label = '乙的新草稿';
    pending.resolve(json({...records[0], label: '甲已保存'})); await flush();
    assert.equal(mounted.state.selected, 'subject-b'); assert.equal(mounted.state.detail.id, 'subject-b'); assert.equal(mounted.state.mode, 'edit'); assert.equal(mounted.state.form.label, '乙的新草稿');
    assert.equal(businessWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('Records requires explicit clearance for face-to-object conversion and transmits personnel null only after confirmation', async () => {
  const dictionaries = classificationDictionaries(), records = [classificationRecord('convert', classificationProfile({position_id: 'position-manager'}))]; let mounted;
  const env = environment((path, init) => {
    if (init.method === 'PUT') {Object.assign(records[0], JSON.parse(init.body)); return json(records[0]);}
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(mounted.state.detail); mounted.state.form.mode = 'object'; mounted.state.save(); await flush();
    assert.equal(businessWrites(env).length, 0); assert.match(mounted.state.error, /明确确认/);
    mounted.state.form.clearPersonnel = true; mounted.state.save(); await flush();
    const body = JSON.parse(businessWrites(env)[0].init.body); assert.equal(body.mode, 'object'); assert.equal(body.personnel, null); assert.equal(Object.hasOwn(body, 'code'), false);
  } finally {mounted?.unmount(); env.restore();}
});

test('Records sends combinable server filters, ignores late old results, and resets without business writes', async () => {
  const dictionaries = classificationDictionaries(), records = [classificationRecord('initial')], slow = deferred(), fast = deferred(); let mounted;
  const env = environment((path, init) => {
    const url = new URL(path, 'https://fixture.invalid');
    if (url.pathname === '/api/subjects' && url.searchParams.has('q')) return url.searchParams.get('q') === 'first' ? slow.promise : fast.promise;
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.filters.q = 'first'; mounted.state.applyFilters(); await flush();
    Object.assign(mounted.state.filters, {q: ' 姓名%_ ', mode: 'face', person_type_id: 'type-internal', department_id: 'department-root', position_id: 'position-manager', tag_ids: ['tag-a', 'tag-b'], unclassified: 'false', include_subdepartments: true});
    mounted.state.applyFilters(); await flush(); fast.resolve(json([classificationRecord('new')])); await flush(); slow.resolve(json([classificationRecord('old')])); await flush();
    assert.deepEqual(mounted.state.rows.map(row => row.id), ['new']); assert.equal(mounted.state.selected, 'new');
    const query = new URL(env.calls.filter(call => call.path.startsWith('/api/subjects?')).at(-1).path, 'https://fixture.invalid').searchParams;
    assert.equal(query.get('q'), '姓名%_'); assert.equal(query.get('department_id'), 'department-root'); assert.equal(query.get('include_subdepartments'), 'true');
    assert.equal(query.get('position_id'), 'position-manager'); assert.deepEqual(query.getAll('tag_id'), ['tag-a', 'tag-b']); assert.equal(query.get('unclassified'), 'false');
    mounted.state.resetFilters(); await flush(); assert.equal(mounted.state.filters.q, ''); assert.equal(mounted.state.listQuery, ''); assert.deepEqual(mounted.state.rows.map(row => row.id), ['initial']);
    assert.equal(businessWrites(env).length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('Records filter failure retains stale results and shows the server error rather than an empty success', async () => {
  const dictionaries = classificationDictionaries(), records = [classificationRecord('existing')]; let mounted;
  const env = environment((path, init) => path.startsWith('/api/subjects?') ? json({detail: '分类项不存在或类别不符'}, 422) : classificationResponse(path, init, dictionaries, records));
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.filters.person_type_id = 'invalid'; mounted.state.applyFilters(); await flush();
    assert.deepEqual(mounted.state.rows.map(row => row.id), ['existing']); assert.equal(mounted.state.listStale, true); assert.equal(mounted.state.error, '分类项不存在或类别不符');
    loaded.api.connection.phase = 'offline'; const count = env.calls.length; mounted.state.applyFilters(); mounted.state.save(); await env.clock.advance(30000);
    assert.equal(env.calls.filter(call => call.init.method && call.init.method !== 'GET').length, 0); assert.ok(env.calls.length <= count + 1, 'only a deduplicated service probe may occur');
  } finally {mounted?.unmount(); env.restore();}
});

test('shared real subject form separates person dimensions, preserves disabled references, and omits person inputs for objects', async () => {
  const dictionaries = classificationDictionaries(), env = environment(() => json({}));
  try {
    const loaded = await modules(); const component = await loaded.component('SubjectFields.vue', true);
    const original = loaded.personnel.newSubjectDraft(classificationRecord('legacy', classificationProfile({position_id: 'position-old', tag_ids: ['tag-old']})));
    const props = {modelValue: original, creating: false, dictionaries, dictionariesReady: true};
    const html = await renderToString(Vue.createSSRApp(component, props));
    assert.match(html, /姓名 \/ 显示名/); assert.match(html, /人员类型/); assert.match(html, /部门 \/ 小组/); assert.match(html, /岗位/); assert.match(html, /标签/); assert.match(html, /工程部 \/ 平台组/);
    assert.match(html, /岗位不会授予账号权限/); const old = html.match(/<option[^>]*value="position-old"[^>]*>/)[0]; assert.doesNotMatch(old, /disabled/);
    const freshHtml = await renderToString(Vue.createSSRApp(component, {...props, creating: true, modelValue: loaded.personnel.newSubjectDraft()}));
    assert.match(freshHtml, /留空由系统自动生成/); assert.match(freshHtml.match(/<option[^>]*value="position-old"[^>]*>/)[0], /disabled/);
    const objectHtml = await renderToString(Vue.createSSRApp(component, {...props, creating: true, modelValue: loaded.personnel.newSubjectDraft(undefined, 'object')}));
    assert.doesNotMatch(objectHtml, /aria-label="人员类型"|仅作参考，可重复；不代替系统编号|<legend>标签/);
    for (const parent of ['Records.vue', 'Dashboard.vue']) assert.match(readFileSync(resolve(root, 'src', parent), 'utf8'), /<SubjectFields\s+v-model=/);
  } finally {env.restore();}
});

test('shared subject form emits full draft updates without erasing the original metadata snapshot', async () => {
  const env = environment(() => json({})); let mounted;
  try {
    const loaded = await modules(); const dictionaries = classificationDictionaries();
    const props = Vue.reactive({modelValue: loaded.personnel.newSubjectDraft(classificationRecord('form', classificationProfile({position_id: 'position-old'}))), creating: false, dictionaries, dictionariesReady: true});
    mounted = mount(await loaded.component('SubjectFields.vue', true), {...props, 'onUpdate:modelValue': value => {props.modelValue = value;}});
    const select = allNodes(mounted.tree).find(node => node.type === 'select' && node['aria-label'] === '人员类型');
    select.onChange({target: {value: 'type-visitor'}}); await flush();
    assert.equal(props.modelValue.personnel.person_type_id, 'type-visitor'); assert.equal(props.modelValue.personnel.position_id, 'position-old');
    assert.equal(props.modelValue.originalPersonnel.position_id, 'position-old'); assert.equal(props.modelValue.code, 'P-form');
  } finally {mounted?.unmount(); env.restore();}
});

test('Dashboard live-new uses the same automatic-code metadata payload and preserves the created ID on photo failure', async () => {
  const dictionaries = classificationDictionaries(), records = []; let mounted;
  const env = environment((path, init) => {
    if (path.startsWith('/api/camera/frame')) return new Response('synthetic-frame-only', {headers: {'Content-Type': 'image/jpeg'}});
    if (path === '/api/subjects' && init.method === 'POST') {const body = JSON.parse(init.body); const created = {...classificationRecord('created-internal-id', classificationProfile(body.personnel)), label: body.label}; records.push(created); return json(created, 201);}
    if (path.endsWith('/photos')) return json({detail: '合成照片保存失败'}, 422);
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api);
    const camera = {id: 'laptop', state: 'online', frame_version: 1, size: [1280, 720], faces: [], detections: [], fps: 1, mode: 'face', last_session: null};
    mounted = mount(await loaded.component('Dashboard.vue'), {camera, counts: null, canPublish: false, canEnroll: true, liveFresh: true, control: {stop() {}}}); await flush(); mounted.state.selection = 'history';
    await mounted.state.openLiveAdd(); mounted.state.enrollMode = 'new'; await flush();
    mounted.state.newRecord.label = '实时合成人员'; mounted.state.newRecord.personnel.external_code = 'REF'; mounted.state.newRecord.personnel.person_type_id = 'type-visitor';
    await mounted.state.saveLiveAdd(); const writes = businessWrites(env);
    assert.equal(writes.length, 2); assert.equal(writes[0].path, '/api/subjects'); const body = JSON.parse(writes[0].init.body);
    assert.equal(Object.hasOwn(body, 'code'), false); assert.equal(body.personnel.external_code, 'REF'); assert.equal(body.personnel.person_type_id, 'type-visitor');
    assert.equal(writes[1].path, '/api/subjects/created-internal-id/photos'); assert.equal(mounted.state.selectedRecord, 'created-internal-id'); assert.equal(mounted.state.enrollMode, 'existing');
    assert.match(mounted.state.enrollError, /档案已创建.*合成照片保存失败/); const count = writes.length; await env.clock.advance(20000); assert.equal(businessWrites(env).length, count);
  } finally {mounted?.unmount(); env.restore();}
});

test('Dashboard failed dictionary load blocks live-new before another frame fetch or archive write', async () => {
  const dictionaries = classificationDictionaries(); let mounted;
  const env = environment((path, init) => path === '/api/personnel/dictionaries' ? json({detail: '字典不可用'}, 503) : path.startsWith('/api/camera/frame') ? new Response('synthetic-preview', {headers: {'Content-Type': 'image/jpeg'}}) : classificationResponse(path, init, dictionaries, []));
  try {
    const loaded = await modules(); authorize(loaded.api); const camera = {state: 'online', frame_version: 1, size: [1280, 720], faces: [], detections: [], mode: 'face'};
    mounted = mount(await loaded.component('Dashboard.vue'), {camera, counts: null, canPublish: false, canEnroll: true, liveFresh: true, control: {stop() {}}}); await flush(); mounted.state.selection = 'history';
    await mounted.state.openLiveAdd(); mounted.state.enrollMode = 'new'; await flush(); mounted.state.newRecord.label = '等待字典';
    const before = env.calls.filter(call => call.path.startsWith('/api/camera/frame')).length; await mounted.state.saveLiveAdd();
    assert.equal(env.calls.filter(call => call.path.startsWith('/api/camera/frame')).length, before); assert.equal(businessWrites(env).length, 0); assert.match(mounted.state.enrollError, /保护原分类/);
  } finally {mounted?.unmount(); env.restore();}
});

test('dictionary management saves independent dimensions, disables references, reports delete 409 and accepts unreferenced 204', async () => {
  const dictionaries = classificationDictionaries(); let mounted, changed = 0;
  const env = environment((path, init) => init.method === 'DELETE' ? path.endsWith('/position-old') ? json({detail: '分类项仍被档案或子部门引用，请停用'}, 409) : new Response(null, {status: 204}) : json({id: 'new-term'}));
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('PersonnelDictionaries.vue'), {dictionaries, ready: true, canManage: true, onChanged: () => changed++});
    mounted.state.kind = 'department'; await flush(); Object.assign(mounted.state.form, {name: '新小组', parent_id: 'department-root'}); await mounted.state.save();
    let write = businessWrites(env)[0]; assert.equal(write.path, '/api/personnel/dictionaries/department'); assert.deepEqual(JSON.parse(write.init.body), {name: '新小组', enabled: true, parent_id: 'department-root'});
    mounted.state.kind = 'position'; await flush(); mounted.state.edit(dictionaries.position[0]); mounted.state.form.enabled = false; await mounted.state.save();
    write = businessWrites(env)[1]; assert.equal(write.path, '/api/personnel/dictionaries/position/position-manager'); assert.equal(JSON.parse(write.init.body).enabled, false);
    await mounted.state.remove(dictionaries.position[1]); assert.equal(mounted.state.error, '分类项仍被档案或子部门引用，请停用');
    const count = businessWrites(env).length; await env.clock.advance(30000); assert.equal(businessWrites(env).length, count);
    await mounted.state.remove(dictionaries.position[0]); assert.equal(changed, 3); assert.match(mounted.state.message, /已删除/);
    assert.ok(businessWrites(env).every(call => !call.path.startsWith('/api/accounts') && !call.path.startsWith('/api/roles')));
  } finally {mounted?.unmount(); env.restore();}
});

test('dictionary management denies missing permission, unconfirmed dictionaries and offline writes', async () => {
  for (const condition of ['permission', 'dictionary', 'offline']) {
    const env = environment(() => json({})); let mounted;
    try {
      const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('PersonnelDictionaries.vue'), {dictionaries: classificationDictionaries(), ready: condition !== 'dictionary', canManage: condition !== 'permission'});
      mounted.state.form.name = '不应写入'; if (condition === 'offline') loaded.api.connection.phase = 'offline';
      await mounted.state.save(); await mounted.state.remove(classificationDictionaries().tag[0]); await flush();
      assert.equal(businessWrites(env).length, 0, condition);
    } finally {mounted?.unmount(); env.restore();}
  }
});

test('dictionary write completion cannot overwrite a newer dimension draft and unmount cancels late UI effects', async () => {
  const first = deferred(), second = deferred(); let count = 0, mounted, changed = 0;
  const env = environment(() => ++count === 1 ? first.promise : second.promise);
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('PersonnelDictionaries.vue'), {dictionaries: classificationDictionaries(), ready: true, canManage: true, onChanged: () => changed++});
    mounted.state.form.name = '旧请求'; const saving = mounted.state.save(); await flush(); mounted.state.kind = 'position'; await flush(); mounted.state.form.name = '新维度草稿';
    first.resolve(json({id: 'old-result'})); await saving; assert.equal(mounted.state.form.name, '新维度草稿'); assert.equal(mounted.state.kind, 'position'); assert.equal(changed, 1);
    const late = mounted.state.save(); await flush(); mounted.unmount(); mounted = null; second.resolve(json({id: 'late-result'})); await late;
    assert.equal(changed, 1); assert.equal(businessWrites(env).length, 2);
  } finally {mounted?.unmount(); env.restore();}
});

test('App dictionary maintenance permission uses the explicit three-permission combination, independent of role and personnel titles', async () => {
  const actor = {...user, role: '项目经理', role_id: 'custom-role', permissions: ['subjects.read', 'subjects.write', 'accounts.manage']};
  const env = environment(path => path === '/_service/status' ? json(ready()) : path === '/api/me' ? json(actor) : json([])); let mounted;
  try {
    const loaded = await modules(); mounted = mount(await loaded.component('App.vue')); await flush(); assert.equal(mounted.state.canManageDictionaries, true);
    mounted.state.user.permissions = ['subjects.read', 'subjects.write']; assert.equal(mounted.state.canManageDictionaries, false);
    mounted.state.user.permissions = ['accounts.manage']; assert.equal(mounted.state.canManageDictionaries, false);
    mounted.state.user.permissions = ['subjects.read', 'subjects.write', 'accounts.manage']; mounted.state.user.role = '任何自定义名称'; assert.equal(mounted.state.canManageDictionaries, true);
  } finally {mounted?.unmount(); env.restore();}
});

test('real Records template shows unclassified legacy data, classification filters and permission-gated dictionary maintenance', async () => {
  const dictionaries = classificationDictionaries(), legacy = classificationRecord('legacy'); delete legacy.personnel;
  const env = environment((path, init) => classificationResponse(path, init, dictionaries, [legacy]));
  try {
    const loaded = await modules(); authorize(loaded.api);
    const Records = await loaded.component('Records.vue', true, `import {onServerPrefetch} from 'vue'; onServerPrefetch(async () => { await load(); });`);
    const html = await renderToString(Vue.createSSRApp(Records, {editable: true, canManageDictionaries: false}));
    assert.match(html, /筛选识别档案/); assert.match(html, /姓名 \/ 系统编号 \/ 参考工号/); assert.match(html, /人员类型/); assert.match(html, /部门 \/ 小组/); assert.match(html, /岗位/); assert.match(html, /未分类/); assert.match(html, /P-legacy/);
    assert.doesNotMatch(html, /维护分类字典<\/button>/);
    const managed = await renderToString(Vue.createSSRApp(Records, {editable: true, canManageDictionaries: true})); assert.match(managed, /维护分类字典<\/button>/);
  } finally {env.restore();}
});

test('Records explains template rebuild is unavailable while preserving photo deletion and history', async () => {
  const dictionaries = classificationDictionaries();
  const record = {...classificationRecord('template-unavailable'), active_revision: 4};
  const photo = {id: 'photo-1', filename: 'reference.jpg', created_at: 1000};
  const detail = {...record, photos: [photo], jobs: [{id: 'job-1', mode: 'face', revision: 4, state: 'published', error: null,
    progress: 1, total: 1, issues: {}, created_at: 1000}], photo_limit: 500, batch_limit: 5};
  const env = environment((path, init) => {
    if (path.endsWith('/photos/photo-1') && init.method === 'DELETE') return json({deleted: true});
    return classificationResponse(path, init, dictionaries, [record]);
  });
  let mounted;
  try {
    const loaded = await modules(); authorize(loaded.api);
    const Records = await loaded.component('Records.vue', true, `detail.value = ${JSON.stringify(detail)}; selected.value = detail.value.id; listLoaded.value = true; listStale.value = false; detailStale.value = false; mode.value = 'edit'; form.value = newSubjectDraft(detail.value); form.value.mode = 'object'`);
    const html = await renderToString(Vue.createSSRApp(Records, {editable: true}));
    assert.match(html, /模板重建暂不可用，当前仅支持参考照片管理，照片不会自动生成识别模板。/);
    assert.match(html, /模板状态<\/span><b>暂不可用/);
    assert.match(html, /保存后只会修改档案识别模式，参考照片不会自动生成识别模板。/);
    assert.match(html, /历史模板任务/); assert.match(html, /已发布/);
    assert.doesNotMatch(html, /重新构建|生效模板|待构建/);
    assert.equal(env.calls.filter(call => call.path.includes('/rebuild')).length, 0, 'view does not issue the unsupported rebuild request');
    const source = readFileSync(resolve(root, 'src/Records.vue'), 'utf8');
    assert.doesNotMatch(source, /\/rebuild/);

    mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.selected = record.id;
    mounted.state.remove(photo); await flush();
    assert.ok(env.calls.some(call => call.path === '/api/subjects/template-unavailable/photos/photo-1' && call.init.method === 'DELETE'),
      'reference photo deletion remains connected to its existing API');
    assert.equal(env.calls.filter(call => call.path.includes('/rebuild')).length, 0);
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 initial slow list cannot hide a confirmed new record or supply its post-write snapshot', async () => {
  const dictionaries = classificationDictionaries(), a = classificationRecord('subject-a'), c = classificationRecord('subject-c'), old = deferred(); let mounted, reads = 0;
  const env = environment((path, init) => {
    if (path === '/api/subjects' && init.method === 'POST') return json(c, 201);
    if (path === '/api/subjects') return ++reads === 1 ? old.promise : json([a, c]);
    return classificationResponse(path, init, dictionaries, [a, c]);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(); mounted.state.form.label = c.label; mounted.state.save(); await flush();
    assert.equal(reads, 2, 'POST confirmation must invalidate the write-before list and issue a new GET');
    old.resolve(json([a])); await flush();
    assert.deepEqual(mounted.state.rows.map(row => row.id), [a.id, c.id]); assert.equal(mounted.state.selected, c.id); assert.equal(mounted.state.detail.id, c.id);
    assert.match(mounted.state.writeConfirmation, /已创建/); assert.ok(mounted.state.writeConfirmation.includes(c.code)); assert.equal(businessWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 slow refresh list cannot supersede the fresh list after a fast create', async () => {
  const dictionaries = classificationDictionaries(), a = classificationRecord('subject-a'), c = classificationRecord('subject-c'), old = deferred(); let mounted, reads = 0;
  const env = environment((path, init) => {
    if (path === '/api/subjects' && init.method === 'POST') return json(c, 201);
    if (path === '/api/subjects') return ++reads === 2 ? old.promise : json(reads > 2 ? [a, c] : [a]);
    return classificationResponse(path, init, dictionaries, [a, c]);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    const refreshing = mounted.state.load(); await flush(); assert.equal(reads, 2);
    mounted.state.edit(); mounted.state.form.label = c.label; mounted.state.save(); await flush(); assert.equal(reads, 3);
    old.resolve(json([a])); await refreshing; await flush();
    assert.equal(mounted.state.selected, c.id); assert.ok(mounted.state.rows.some(row => row.id === c.id)); assert.ok(mounted.state.writeConfirmation.includes(c.code));
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 lost view ownership retains a specific write acknowledgement without taking the new filter or draft', async () => {
  const dictionaries = classificationDictionaries(), records = [classificationRecord('subject-a'), classificationRecord('subject-b')], pending = deferred(); let mounted;
  const env = environment((path, init) => {
    if (init.method === 'PUT') return pending.promise;
    if (path.startsWith('/api/subjects?')) return json([records[1]]);
    return classificationResponse(path, init, dictionaries, records);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(mounted.state.detail); mounted.state.form.label = '甲确认已更新'; mounted.state.save(); await flush();
    mounted.state.mode = null; mounted.state.filters.q = 'subject-b'; mounted.state.applyFilters(); await flush(); mounted.state.edit(mounted.state.detail); mounted.state.form.label = '保留乙新草稿';
    pending.resolve(json({...records[0], label: '甲确认已更新'})); await flush();
    assert.equal(mounted.state.selected, records[1].id); assert.equal(mounted.state.detail.id, records[1].id); assert.equal(mounted.state.mode, 'edit'); assert.equal(mounted.state.form.label, '保留乙新草稿');
    assert.match(mounted.state.writeConfirmation, /已保存/); assert.ok(mounted.state.writeConfirmation.includes(records[0].code)); assert.equal(businessWrites(env).length, 1);
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 confirmed create stays acknowledged when its fresh list read fails', async () => {
  const dictionaries = classificationDictionaries(), a = classificationRecord('subject-a'), c = classificationRecord('subject-c'); let mounted, reads = 0;
  const env = environment((path, init) => {
    if (path === '/api/subjects' && init.method === 'POST') return json(c, 201);
    if (path === '/api/subjects' && ++reads > 1) return json({detail: '合成写后列表故障'}, 503);
    return classificationResponse(path, init, dictionaries, [a]);
  });
  try {
    const loaded = await modules(); authorize(loaded.api); mounted = mount(await loaded.component('Records.vue'), {editable: true}); await flush();
    mounted.state.edit(); mounted.state.form.label = c.label; mounted.state.save(); await flush();
    assert.equal(mounted.state.listStale, true); assert.ok(mounted.state.writeConfirmation.includes(c.code)); assert.match(mounted.state.error, /确认成功.*合成写后列表故障/);
    const count = businessWrites(env).length; await env.clock.advance(20000); assert.equal(businessWrites(env).length, count);
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 newly selected tag remains cancellable after dictionary disable but cannot be newly re-added', async () => {
  const env = environment(() => json({})); let mounted;
  try {
    const loaded = await modules(), Component = await loaded.component('SubjectFields.vue', true), draft = Vue.ref(loaded.personnel.newSubjectDraft()), dictionaries = Vue.ref(classificationDictionaries());
    mounted = mount({setup() {return () => Vue.h(Component, {modelValue: draft.value, creating: true, dictionaries: dictionaries.value, dictionariesReady: true, 'onUpdate:modelValue': value => {draft.value = value;}});}});
    const tagInputs = () => allNodes(allNodes(mounted.tree).find(node => node.type === 'fieldset')).filter(node => node.type === 'checkbox');
    tagInputs()[0].onChange({target: {checked: true}}); await flush();
    dictionaries.value = {...dictionaries.value, tag: dictionaries.value.tag.map(term => term.id === 'tag-a' ? {...term, enabled: false, selectable: false} : term)}; await flush();
    const selected = tagInputs().find(node => node.checked); assert.ok(selected); assert.equal(!!selected.disabled, false, 'checked draft-only disabled tag must be removable'); assert.deepEqual(draft.value.personnel.tag_ids, ['tag-a']);
    selected.onChange({target: {checked: false}}); await flush(); assert.deepEqual(draft.value.personnel.tag_ids, []); assert.equal(!!tagInputs()[0].disabled, true);
    tagInputs()[0].onChange({target: {checked: true}}); await flush(); assert.deepEqual(draft.value.personnel.tag_ids, [], 'cannot re-add a newly disabled tag');
    draft.value = loaded.personnel.newSubjectDraft(classificationRecord('saved', classificationProfile({tag_ids: ['tag-old']}))); await flush();
    assert.deepEqual(draft.value.personnel.tag_ids, ['tag-old']); const oldTag = tagInputs().find(node => node.checked); assert.ok(oldTag); assert.equal(!!oldTag.disabled, false, 'saved disabled reference remains compatible');
  } finally {mounted?.unmount(); env.restore();}
});

test('review P2 newly selected deleted tag stays visible until explicit cancellation and never silently disappears from the draft', async () => {
  const env = environment(() => json({})); let mounted;
  try {
    const loaded = await modules(), Component = await loaded.component('SubjectFields.vue', true), draft = Vue.ref(loaded.personnel.newSubjectDraft()), dictionaries = Vue.ref(classificationDictionaries());
    mounted = mount({setup() {return () => Vue.h(Component, {modelValue: draft.value, creating: true, dictionaries: dictionaries.value, dictionariesReady: true, 'onUpdate:modelValue': value => {draft.value = value;}});}});
    const tagInputs = () => allNodes(allNodes(mounted.tree).find(node => node.type === 'fieldset')).filter(node => node.type === 'checkbox');
    tagInputs()[0].onChange({target: {checked: true}}); await flush(); dictionaries.value = {...dictionaries.value, tag: dictionaries.value.tag.filter(term => term.id !== 'tag-a')}; await flush();
    assert.deepEqual(draft.value.personnel.tag_ids, ['tag-a']); const orphan = tagInputs().find(node => node.checked); assert.ok(orphan, 'missing draft tag must remain visible'); assert.equal(!!orphan.disabled, false);
    const text = allNodes(mounted.tree).map(node => node.text ?? '').join(''); assert.match(text, /草稿|不可用/); assert.match(text, /tag-a/);
    orphan.onChange({target: {checked: false}}); await flush(); assert.deepEqual(draft.value.personnel.tag_ids, []); assert.ok(tagInputs().every(node => !node.checked));
    orphan.onChange({target: {checked: true}}); await flush(); assert.deepEqual(draft.value.personnel.tag_ids, []);
  } finally {mounted?.unmount(); env.restore();}
});
