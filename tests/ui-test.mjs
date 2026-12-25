import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';

const src = resolve('extension');
const read = (name) => readFileSync(join(src, name), 'utf8');
const html = read('sidepanel.html');
const manifest = JSON.parse(read('manifest.json'));
const pause = () => new Promise((done) => setImmediate(done));

class EventTargetDouble {
  listeners = new Map();
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    if (!list.includes(fn)) this.listeners.set(type, [...list, fn]);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((listener) => listener !== fn));
  }
  async fire(type, fields = {}) {
    const event = {
      target: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...fields,
    };
    for (const listener of this.listeners.get(type) || []) await listener(event);
  }
}

const voidTags = new Set(['meta', 'link', 'img', 'input', 'br', 'hr']);
class ElementDouble extends EventTargetDouble {
  constructor(tag, doc) {
    super();
    this.tag = tag;
    this.document = doc;
    this.children = [];
    this.attributes = new Map();
    this.tokens = new Set();
    this.style = {};
    this.dataset = {};
    this.parentElement = null;
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.id = '';
    this._text = '';
    this.classList = {
      add: (...tokens) => tokens.forEach((token) => this.tokens.add(token)),
      remove: (...tokens) => tokens.forEach((token) => this.tokens.delete(token)),
      contains: (token) => this.tokens.has(token),
      toggle: (token, force = !this.tokens.has(token)) => {
        if (force) this.tokens.add(token);
        else this.tokens.delete(token);
        return force;
      },
    };
  }
  get className() { return [...this.tokens].join(' '); }
  set className(value) { this.tokens = new Set(value.split(/\s+/).filter(Boolean)); }
  setAttribute(name, value) {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'value') this.value = value;
    if (name === 'hidden') this.hidden = true;
  }
  get src() { return this.attributes.get('src') || ''; }
  set src(value) { this.attributes.set('src', value); }
  removeAttribute(name) { this.attributes.delete(name); }
  get isConnected() {
    return this === this.document.documentElement || Boolean(this.parentElement?.isConnected);
  }
  get lastElementChild() { return this.children.filter((child) => child.tag !== '#text').at(-1) || null; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  set innerHTML(value) { this.replaceChildren(); parseMarkup(value, this, this.document); }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) {
    node.remove();
    this.children.push(node);
    node.parentElement = this;
    return node;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  before(node) {
    if (!this.parentElement) return;
    node.remove();
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 0, node);
    node.parentElement = this.parentElement;
  }
  querySelectorAll(selector) {
    const matches = (item) => {
      if (selector.startsWith('#')) return item.id === selector.slice(1);
      if (selector.startsWith('.')) return selector.slice(1).split('.').every((name) => item.tokens.has(name));
      return item.tag === selector;
    };
    const results = [];
    const visit = (root) => {
      for (const child of root.children) {
        if (matches(child)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.document.activeElement = this; }
  scrollIntoView() {}
  getBoundingClientRect() {
    return Object.fromEntries(['top', 'left', 'width', 'height'].map((key) =>
      [key, Number.parseFloat(this.style[key]) || 0]));
  }
  getContext(type) {
    assert.equal(this.tag, 'canvas');
    assert.equal(type, '2d');
    return {drawImage: (_image, ...coords) => this.document.canvasCalls.push(coords)};
  }
  toDataURL(type) {
    assert.equal(this.tag, 'canvas');
    assert.equal(type, 'image/png');
    return 'data:image/png;base64,TEST_CROPPED_IMAGE';
  }
}

function parseMarkup(markup, root, doc) {
  const stack = [root];
  for (const token of markup.match(/<!--[\s\S]*?-->|<![^>]*>|<[^>]+>|[^<]+/g) || []) {
    if (token.startsWith('<!')) continue;
    if (token.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (!token.startsWith('<')) {
      stack.at(-1).appendChild(doc.createTextNode(token));
      continue;
    }
    const match = token.match(/^<([\w-]+)\s*([^>]*)/);
    if (!match) continue;
    const node = doc.createElement(match[1]);
    for (const attr of match[2].matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g)) node.setAttribute(attr[1], attr[2] || '');
    stack.at(-1).appendChild(node);
    if (!voidTags.has(node.tag)) stack.push(node);
  }
}

class DocumentDouble extends EventTargetDouble {
  canvasCalls = [];
  constructor(markup = '') {
    super();
    this.documentElement = this.createElement('document');
    parseMarkup(markup, this.documentElement, this);
  }
  createElement(tag) { return new ElementDouble(tag, this); }
  createTextNode(text) {
    const n = this.createElement('#text');
    n.textContent = text;
    return n;
  }
  getElementById(id) { return this.documentElement.querySelector('#' + id); }
}

const sampleCodes = {
  t01: ['wallet = 50','for cost in [8, 13, 5, 17]:','    if cost >= 12:','        wallet -= cost','print(wallet)'].join('\n'),
  t01Swapped: ['wallet = 50','for cost in [8, 17, 5, 13]:','    if cost >= 12:','        wallet -= cost','print(wallet)'].join('\n'),
  t06: ['passed_total = 0','for grade in [9, 3, 7]:','    if grade >= 7:','        passed_total += grade','print(passed_total)'].join('\n'),
};
const tutorQuestion = '두 번째 반복 직후 wallet 값은 얼마인가요?';
const analysisResult = JSON.stringify({mode:'understand', reason:'리스트 반복과 조건식입니다.', diagnosis:''});
const conceptResult = JSON.stringify({
  type:'decision', title:'조건을 먼저 판단', items:[{label:'예시 조건', value:'통과 여부'}],
  explanation:'조건을 확인한 뒤 값을 바꿉니다.', reveal:'기준과 현재 원소를 비교하세요.',
});
const noteResult = JSON.stringify({title:'조건부 잔액 차감',summary:'조건에 따라 잔액을 변경합니다.',confused:'',keyPoint:'조건이 참일 때만 차감합니다.'});

function apiReply(body,state) {
  const replies = {
    ocr:JSON.stringify({language:'Python',code:state.code}),
    concept:'반복문과 조건문으로 잔액을 조정해요.',
    diagnose:analysisResult,
    solution:'함수를 호출하면 return의 값을 돌려줘요.',
    orient:'초기 잔액을 조건에 따라 차감하는 코드입니다.\\n' + tutorQuestion,
    visual:conceptResult,
    answer:state.grade,
    progress:'{"state":"CONTINUE","reason":"시험 응답"}',
    hint:'현재 비용을 기준값과 비교하세요.',
    support:'조건이 거짓일 때에는 어떻게 될까요?',
    followup:'세 번째 반복에서 차감했나요?',
    note:noteResult,
    deepen:'조건을 바꾸면 어떤 일이 생기나요?',
  };
  return replies[body.task];
}

const completed = [];
async function inspect(label, fn) {
  try {
    const details = await fn();
    completed.push({label, ok:true, details});
  } catch (error) {
    completed.push({label, ok:false, error:String(error.stack || error)});
  }
}

async function boot(configured = true) {
  const calls = { requests:[], crop:[], capture:[], canvas:[], console:[] };
  const state = {code:sampleCodes.t01, grade:'조건을 다시 계산해 보세요. 두 번째 반복의 잔액은 얼마인가요?'};
  const store = {};
  const storageSubscribers = [];
  const tab = {id:21, windowId:8, url:'https://example.invalid/colab-fixture'};
  let page;
  const change = (changes) => storageSubscribers.forEach((fn) => fn(changes, 'local'));
  const storageLocal = {
    async setAccessLevel() {},
    async get(keys) {
      const names = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter((key) => key in store).map((key) => [key, structuredClone(store[key])]));
    },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = {oldValue:store[key],newValue:structuredClone(value)};
        store[key] = structuredClone(value);
      }
      change(changes);
    },
    async remove(keys) {
      const changes = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        changes[key] = {oldValue:store[key]};
        delete store[key];
      }
      change(changes);
    },
  };
  const background = [];
  const content = [];
  const backgroundMessage = (message, sender) => new Promise((done) => {
    const waiting = background.some((listener) => listener(message, sender, done) === true);
    if (!waiting) done(undefined);
  });
  const storage = {local:storageLocal,onChanged:{addListener(fn){storageSubscribers.push(fn);}}};
  const tabs = {
    async query(opts) { return [state.tabSwitched && opts.windowId ? {...tab,id:22} : tab]; },
    async captureVisibleTab(window, opts) {
      calls.capture.push({window, opts});
      if (state.captureError) throw new Error('MOCK browser capture rejected');
      return 'data:image/png;base64,TEST_VIEWPORT_IMAGE';
    },
    async sendMessage(id, message) {
      assert.equal(id, tab.id);
      calls.crop.push(message.type);
      if (state.oneInjectionFailure && message.type === 'START_CROP') {
        state.oneInjectionFailure = false;
        throw new Error('Receiving end does not exist');
      }
      content.forEach((fn) => fn(message, {}, () => {}));
    },
  };
  const auditConsole = Object.fromEntries(['log','error','warn','debug'].map((level) =>
    [level, (...args) => calls.console.push({level,text:args.map(String).join(' ')})]));
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  const extensionUrl = 'chrome-extension://' + id + '/';
  const identityCallback = 'https://' + id + '.chromiumapp.org/auth';
  const server = 'https://sampleprojectabc.supabase.co';
  const croppedUrl = 'data:image/png;base64,' + Buffer.from('ONLY_CROPPED_IMAGE').toString('base64');
  const viewportUrl = 'data:image/png;base64,TEST_VIEWPORT_IMAGE';
  const backgroundContext = vm.createContext({
    console:auditConsole, URL, TextEncoder, crypto:webcrypto, btoa, AbortSignal,
    createImageBitmap:async()=>({width:1600,height:1200,close(){}}),
    OffscreenCanvas:class {
      constructor(width,height){this.width=width;this.height=height;}
      getContext(){return {drawImage:(_image,...coords)=>calls.canvas.push(coords)};}
      async convertToBlob(){return new Blob(['ONLY_CROPPED_IMAGE'],{type:'image/png'});}
    },
    fetch:async (href,opts={})=>{
      if (href === viewportUrl) return new Response(new Blob(['WHOLE_VIEWPORT']));
      if (href.endsWith('/auth/v1/token?grant_type=pkce')) return Response.json({
        user:{id:'01234567-ab89-4012-8123-0123456789ab',email:'learner@example.invalid'},access_token:'test-access',refresh_token:'test-refresh',expires_in:3600,
      });
      if (href.endsWith('/auth/v1/logout?scope=local')) return new Response(null,{status:204});
      assert.equal(href,server+'/functions/v1/codementor-ai');
      const quota={limit:30,used:3,remaining:27,resetsAt:"2026-12-17T15:00:00Z",serviceAvailable:true};
      if (opts.method === 'GET') return Response.json({ok:true,quota,aiEnabled:true});
      const body=JSON.parse(opts.body);
      calls.requests.push(body);
      if (body.task === 'ocr' && state.ocrDeferred) await state.ocrDeferred;
      if (body.task === 'diagnose' && state.analysisDeferred) await state.analysisDeferred;
      if (body.task === 'ocr' && state.ocrError) return Response.json({ok:false,error:{code:"AI_UNAVAILABLE",message:"MOCK OCR service unavailable"},quota},{status:502});
      return Response.json({ok:true,text:apiReply(body,state),quota});
    },
    chrome:{
      runtime:{id,getURL:path=>extensionUrl+path,onMessage:{addListener(fn){background.push(fn);}}},
      identity:{getRedirectURL:path=>identityCallback,async launchWebAuthFlow(){return identityCallback+'?code=test-code';}},
      sidePanel:{async setPanelBehavior(options){calls.panelBehavior=options;}},
      tabs,storage,
    },
  });
  backgroundContext.importScripts = (...files) => {
    for (const path of files) {
      if (path === 'public-config.js' && configured) {
        backgroundContext.CodeMentorPublicConfig={supabaseUrl:server,publishableKey:'sb_publishable_fixture'};
      } else vm.runInContext(read(path),backgroundContext,{filename:path,timeout:1000});
    }
  };
  vm.runInContext(read('background.js'),backgroundContext,{filename:'background.js',timeout:1000});
  const makeWindow = (doc, chrome) => {
    const window = new EventTargetDouble();
    Object.assign(window, {
      console:auditConsole, document:doc, chrome, innerWidth:800, innerHeight:600,
      setTimeout(fn){return setImmediate(fn);}, clearTimeout:clearImmediate,
      scrollTo(){},
    });
    window.window = window;
    return window;
  };
  const pageDoc = new DocumentDouble();
  page = makeWindow(pageDoc, {runtime:{
    onMessage:{addListener(fn){content.push(fn);}},
    sendMessage: (message) => backgroundMessage(message, {id,tab,url:tab.url}),
  }});
  const pageContext = vm.createContext(page);
  vm.runInContext(read('content.js'), pageContext, {filename:'content.js',timeout:1000});

  const panelDoc = new DocumentDouble(html);
  const panel = makeWindow(panelDoc, {
    runtime:{sendMessage:(message)=>backgroundMessage(message,{id,url:extensionUrl+"sidepanel.html"})}, tabs, storage,
    scripting:{
      async insertCSS(options){ calls.injectCSS = Array.from(options.files); },
      async executeScript(options){
        calls.injectScript = Array.from(options.files);
        vm.runInContext(read('content.js'),pageContext,{filename:'content-reinject.js',timeout:1000});
      },
    },
  });
  panel.Image = class {
    naturalWidth = 1600;
    naturalHeight = 1200;
    set src(_url) { queueMicrotask(() => this.onload?.()); }
  };
  panel.navigator = {clipboard:{async writeText(text){calls.clipboard=text;}}};
  panel.fetch = async () => { throw new Error('The side panel must use its background worker.'); };
  const panelContext = vm.createContext(panel);
  for (const path of [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((match) => match[1])) {
    vm.runInContext(read(path), panelContext, {filename:path,timeout:1000});
  }
  await pause();
  const at = panelDoc.getElementById.bind(panelDoc);
  const click = async (id) => {
    const node = at(id);
    assert.ok(node, 'HTML control exists: ' + id);
    assert.equal(node.disabled, false, 'HTML control enabled: ' + id);
    await node.fire('click');
    await pause();
  };
  const drag = async () => {
    await click('cropButton');
    const overlay = pageDoc.getElementById('codementor-crop-overlay');
    assert.equal(pageDoc.activeElement, overlay);
    await overlay.fire('mousedown',{clientX:250,clientY:145});
    await overlay.fire('mousemove',{clientX:50,clientY:35});
    await overlay.fire('mouseup',{clientX:50,clientY:35});
    await pause();
  };
  const js = (code) => vm.runInContext(code,panelContext);
  const seed = async () => {
    if (state.withAPI) await authorize();
    at('recognizedCode').value=state.code;
    at('languageBadge').textContent='언어: Python';
    await click('startTutorButton');
  };
  async function authorize() {
    if (!js('publicAccount.signedIn')) await click('aiLoginButton');
    at('aiConsent').checked=true;
    await at('aiConsent').fire('change');
    await pause();
  }
  const respond = async (answer) => { at('studentAnswer').value=answer; await click('sendAnswerButton'); };
  return {authorize,click,at,js,seed,drag,respond,calls,state,store,pageDoc,page,panel,panelDoc,storageLocal,croppedUrl,
    pageMessage:(message)=>backgroundMessage(message,{id,tab,url:tab.url})};
}

await inspect('Manifest and side-panel scripts resolve with original extension storage keys', async () => {
  const refs = [manifest.background.service_worker,manifest.side_panel.default_path,
    'content.js','content.css','public-worker.js','public-config.js', ...Object.values(manifest.icons),
    ...[...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)].map((m)=>m[1])];
  assert.equal(manifest.version,'1.9.1');
  assert.deepEqual(manifest.host_permissions,[]);
  assert.ok(!manifest.content_scripts);
  assert.ok(!manifest.permissions.includes('tabs'));
  assert.ok(manifest.permissions.includes('identity'));
  for (const path of refs) assert.ok(existsSync(join(src,path)),path);
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m)=>m[1]));
  const bindings = ['sidepanel.js','trace-lesson.js','public-account.js'].flatMap((path)=>
    [...read(path).matchAll(/getElementById\("([^"]+)"\)/g)].map((m)=>m[1]));
  for (const id of bindings) assert.ok(ids.has(id),id);
});

await inspect('Chrome message chain, reverse drag, scaled crop, and both Escape routes', async () => {
  const a=await boot();
  await a.drag();
  assert.equal(a.calls.capture.length,1);
  assert.equal(a.calls.capture[0].window,8);
  assert.equal(a.store.latestCapture.cropped,true);
  assert.equal(a.store.latestCapture.dataUrl,a.croppedUrl);
  assert.equal(a.store.latestCapture.rect,undefined);
  assert.deepEqual(a.calls.canvas[0],[100,70,400,220,0,0,400,220]);
  assert.equal(a.at('previewCard').classList.contains('hidden'),false);
  assert.equal(a.at('cancelCropButton').classList.contains('hidden'),true);
  await a.click('cropButton');
  await a.page.fire('keydown',{key:'Escape'});
  await pause();
  assert.equal(a.pageDoc.getElementById('codementor-crop-overlay'),null);
  assert.equal(a.at('cancelCropButton').classList.contains('hidden'),true);
  await a.click('cropButton');
  await a.panel.fire('keydown',{key:'Escape'});
  assert.equal(a.pageDoc.getElementById('codementor-crop-overlay'),null);
  assert.equal(a.calls.capture.length,1);
});

await inspect('Content script reinjection is idempotent on an existing Colab tab', async () => {
  const a=await boot();
  a.state.oneInjectionFailure=true;
  await a.drag();
  assert.deepEqual(a.calls.injectCSS,['content.css']);
  assert.deepEqual(a.calls.injectScript,['content.js']);
  assert.deepEqual(a.calls.crop,['START_CROP','START_CROP']);
  assert.equal(a.calls.capture.length,1);
});

await inspect('Capture error and changed-tab rejection surface in the side panel', async () => {
  const a=await boot();
  a.state.captureError=true;
  await a.drag();
  assert.match(a.at('status').textContent,/캡처 실패.*MOCK/);
  assert.equal(a.at('cancelCropButton').classList.contains('hidden'),true);
  a.state.captureError=false;
  a.state.tabSwitched=true;
  await a.drag();
  assert.equal(a.calls.capture.length,1);
  assert.match(a.at('status').textContent,/탭이 바뀌었어요/);
});

await inspect('OCR asks for account and consent; sends only cropped data to the backend', async () => {
  const a=await boot();
  await a.drag();
  await a.click('visionButton');
  assert.equal(a.calls.requests.length,0);
  assert.equal(a.at('aiAccountBox').open,true);
  assert.equal(a.at('aiLoginButton').classList.contains('hidden'),false);
  await a.click('aiLoginButton');
  assert.match(a.at('aiAccountStatus').textContent,/로그인됨/);
  await a.click('visionButton');
  assert.equal(a.calls.requests.length,0);
  await a.authorize();
  a.state.ocrError=true;
  await a.click('visionButton');
  assert.match(a.at('visionStatus').textContent,/MOCK OCR/);
  assert.equal(a.at('visionButton').disabled,false);
  a.state.ocrError=false;
  await a.click('visionButton');
  assert.deepEqual(a.calls.requests.at(-1),{task:'ocr',image:a.croppedUrl});
  assert.equal(a.at('recognizedCode').value,sampleCodes.t01);
  assert.equal(a.store.latestRecognizedCode.language,'Python');
  assert.ok(a.at('aiUsage').textContent.includes('27/30'));
  const noAccess=await a.pageMessage({type:"PUBLIC_AI",task:"answer",input:"x"});
  assert.equal(noAccess,undefined);
  await a.click('aiLogoutButton');
  assert.equal(a.store.codeMentorPublicSession,undefined);
  assert.equal(a.store.latestRecognizedCode.language,'Python');
});

await inspect('A fresh guest can start the built-in example without a server or a login', async () => {
  const a=await boot(false);
  await a.click('sampleCodeButton');
  assert.equal(a.calls.requests.length,0);
  assert.equal(a.js('traceLesson.current.question.expected'),37);
  assert.match(a.at('aiAccountStatus').textContent,/공개 서버 연결/);
  await a.respond('37입니다');
  assert.equal(a.js('traceLesson.current.question.expected'),20);
});

await inspect('AI explanations are opt-in and cost no implicit request', async () => {
  const a=await boot();
  await a.authorize();
  await a.seed();
  assert.equal(a.calls.requests.length,0);
  await a.click('traceExplanationButton');
  assert.deepEqual(a.calls.requests.map(r=>r.task),['concept']);
  assert.match(a.at('modeReason').textContent,/반복문과 조건문/);
});

await inspect('Pasted Python starts an offline T01 session', async () => {
  const a=await boot();
  await a.click('manualCodeButton');
  assert.equal(a.at('recognizedCard').classList.contains('hidden'),false);
  a.at('recognizedCode').value=sampleCodes.t01;
  await a.at('recognizedCode').fire('input');
  await a.click('startTutorButton');
  assert.match(a.at('modeBadge').textContent,/Python 실행 상태/);
  assert.match(a.at('chatArea').textContent,/두 번째 반복 직후의 wallet/);
  assert.equal(a.js('traceLesson.current.question.expected'),37);
  assert.equal(a.calls.requests.length,0);
});

await inspect('Reference grading distinguishes the T01 intermediate 37 from the final 20', async () => {
  const a=await boot();
  await a.seed();
  await a.respond('20');
  assert.equal(a.js('traceLesson.current.wrong'),1);
  assert.equal(a.js('traceLesson.current.question.expected'),37);
  assert.equal(a.at('chatArea').querySelectorAll('.trace-card').length,0);
  assert.ok(a.at('chatArea').querySelector('.trace-variation-button'));
  await a.respond('37 또는 20');
  assert.equal(a.js('traceLesson.current.wrong'),1);
  await a.respond('42');
  assert.equal(a.js('traceLesson.current.wrong'),2);
  const detail=a.at('chatArea').querySelectorAll('.trace-card').at(-1).textContent;
  assert.match(detail,/두 번째 반복/);
  assert.match(detail,/cost = 13/);
  assert.match(detail,/wallet = 50/);
  assert.match(detail,/True/);
  assert.match(detail,/wallet = \?/);
  await a.respond('37입니다');
  assert.equal(a.js('traceLesson.current.question.expected'),20);
  assert.equal(a.js('traceLesson.answered'),1);
  assert.equal(a.calls.requests.length,0);
});

await inspect('Manual hints keep their own stage and do not count as mistakes', async () => {
  const a=await boot();
  await a.seed();
  await a.click('hintButton');
  assert.match(a.at('tutorStatus').textContent,/힌트 1단계/);
  assert.equal(a.at('chatArea').querySelectorAll('.trace-card').length,0);
  await a.click('hintButton');
  assert.equal(a.at('chatArea').querySelectorAll('.trace-card').length,1);
  assert.equal(a.js('traceLesson.current.wrong'),0);
  assert.equal(a.js('traceLesson.current.question.expected'),37);
});

await inspect('Runtime errors remain visible without a login and do not generate a grading question', async () => {
  const a=await boot(false);
  a.state.code='len = 0\nprint(len([1, 2]))';
  await a.seed();
  assert.equal(a.at('modeBadge').textContent,'Python 실행 오류');
  assert.match(a.at('modeReason').textContent,/len.*변수.*호출/);
  assert.equal(a.js('traceLesson'),null);
  assert.equal(a.at('answerArea').classList.contains('hidden'),true);
  assert.ok(!a.at('aiAccountBox').open);
  assert.equal(a.calls.requests.length,0);
  await a.click('sampleCodeButton');
  assert.equal(a.js('traceLesson.current.question.expected'),37);
  assert.equal(a.calls.requests.length,0);
});

await inspect('An immediate solution request reveals 37 and advances to the next question', async () => {
  const a=await boot();
  await a.seed();
  await a.respond('모르겠어요');
  assert.match(a.at('chatArea').textContent,/정답은 37/);
  assert.match(a.at('chatArea').querySelector('.trace-card').textContent,/wallet = 37/);
  assert.equal(a.js('traceLesson.current.question.expected'),20);
  assert.equal(a.js('traceLesson.current.wrong'),0);
  await a.respond('정답 알려줘');
  assert.match(a.at('chatArea').textContent,/정답은 20/);
  assert.equal(a.js('traceLesson.current.question.type'),'condition');
});

await inspect('What-if predicts T06, compares outputs and conditions, and keeps the original question', async () => {
  const a=await boot();
  a.state.code=sampleCodes.t06;
  await a.seed();
  a.at('whatIfCode').value=sampleCodes.t06.replace('>= 7','> 7');
  await a.at('whatIfCode').fire('input');
  await a.click('prepareWhatIfButton');
  assert.match(a.at('whatIfPrompt').textContent,/최종 출력/);
  assert.equal(a.at('whatIfResult').textContent,'');
  a.at('whatIfAnswer').value='9';
  await a.click('submitWhatIfButton');
  assert.match(a.at('whatIfStatus').textContent,/맞아요/);
  assert.match(a.at('whatIfResult').textContent,/원본 출력16변경 출력9/);
  assert.match(a.at('whatIfResult').textContent,/3 \/ 3회차/);
  assert.match(a.at('whatIfResult').textContent,/조건 참.*True/s);
  assert.match(a.at('whatIfResult').textContent,/조건 거짓.*False/s);
  await a.click('closeWhatIfButton');
  assert.equal(a.at('whatIfBox').open,false);
  assert.equal(a.js('traceLesson.current.question.expected'),9);
  assert.equal(a.js('traceLesson.current.wrong'),0);
});

await inspect('Selecting a fresh capture resets the old question and clears old OCR', async () => {
  const a=await boot();
  await a.seed();
  await a.respond('37');
  await a.storageLocal.set({latestRecognizedCode:{language:'Python',code:sampleCodes.t01}});
  await a.drag();
  assert.equal(a.js('traceLesson'),null);
  assert.equal(a.js('tutorState.question'),null);
  assert.equal(a.js('tutorState.history.length'),0);
  assert.equal(a.store.latestRecognizedCode,undefined);
  assert.equal(a.at('recognizedCode').value,'');
  assert.ok(a.store.latestCapture);
});

await inspect('Older in-flight OCR cannot replace a fresh capture', async () => {
  const a=await boot();
  await a.authorize();
  await a.drag();
  let release;
  a.state.ocrDeferred=new Promise((done)=>{release=done;});
  const prior=a.at('visionButton').fire('click');
  await pause();
  assert.equal(a.calls.requests.length,1);
  await a.drag();
  release();
  await prior;
  await pause();
  assert.equal(a.store.latestRecognizedCode,undefined);
  assert.equal(a.at('recognizedCode').value,'');
  assert.equal(a.at('visionButton').disabled,false);
});

await inspect('Unsupported Python uses AI explanation and provides a solution on request', async () => {
  const a=await boot();
  a.state.withAPI=true;
  a.state.code='def f():\n    return 1\nprint(f())';
  await a.seed();
  assert.equal(a.js('traceLesson'),null);
  assert.match(a.at('modeReason').textContent,/추적 범위/);
  assert.ok(a.calls.requests.some((r)=>r.input?.includes?.(a.state.code)));
  await a.respond('정답 알려주세요');
  assert.match(a.at('chatArea').textContent,/return의 값을 돌려줘요/);
  assert.ok(a.calls.requests.some((r)=>r.task==='solution'));
  assert.ok(a.calls.requests.some((r)=>r.task==='followup'));
});

await inspect('Editing code discards an earlier in-flight AI analysis', async () => {
  const a=await boot();
  await a.authorize();
  a.at('recognizedCode').value='def f():\n    return 1\nprint(f())';
  let release;
  a.state.analysisDeferred=new Promise((done)=>{release=done;});
  const prior=a.at('startTutorButton').fire('click');
  await pause();
  a.at('recognizedCode').value=sampleCodes.t06;
  await a.at('recognizedCode').fire('input');
  await a.click('startTutorButton');
  release();
  await prior;
  assert.equal(a.js('traceLesson.current.question.expected'),9);
  assert.equal(a.js('tutorState.mode'),'understand');
  assert.equal(a.calls.requests.filter((r)=>r.task==='orient').length,0);
});

await inspect('Local study notes persist and new session clears live state without deleting history', async () => {
  const a=await boot();
  await a.authorize();
  await a.drag();
  await a.click('visionButton');
  await a.click('startTutorButton');
  await a.respond('37');
  await a.click('manualFinishButton');
  assert.equal(a.store.learningHistory.length,1);
  assert.match(a.store.learningHistory[0].note.summary,/1개를 참조값과 일치/);
  await a.click('openHistoryButton');
  await a.at('historyList').querySelector('.history-item').fire('click');
  assert.match(a.at('historyConversation').textContent,/나: 37/);
  await a.click('closeHistoryButton');
  await a.click('newSessionButton');
  assert.equal(a.at('previewCard').classList.contains('hidden'),true);
  assert.equal(a.store.latestCapture,undefined);
  assert.equal(a.store.latestRecognizedCode,undefined);
  assert.equal(a.store.learningHistory.length,1);
  assert.equal(a.js('traceLesson'),null);
  assert.equal(a.at('visionButton').disabled,false);
});

for (const item of completed) {
  console.log((item.ok?'PASS':'FAIL') + ' ' + item.label);
  if (!item.ok) console.log(item.error);
}
console.log('Integration flows: '+completed.filter((item)=>item.ok).length+'/'+completed.length);
if (completed.some((item)=>!item.ok)) process.exitCode=1;
