const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(`${__dirname}/app.js`, 'utf8');
const context = vm.createContext({});
vm.runInContext(source.slice(0, source.indexOf("\n$$('[data-icon]')")), context);
const drawer = vm.runInContext('FlowlineRunDrawer', context);

const cmd = {id:'cmd',type:'cmd',name:'Command',command:'cat'};
const run = {id:'run-1',context:{sha:'base-sha'},diff:'run-diff',snapshot:{nodes:[cmd]}};

test('Input retains exact JSON numbers and escapes actual input and instructions', () => {
  const raw = String.raw`{"data":{"large":9007199254740993,"exponent":1e400,"html":"<img onerror=alert(1)>","text":"{a,b}: \"quoted\" \\path\nnext","values":[true,null,{},[]]}}`;
  const result = {
    status:'success', inputJson:JSON.parse(raw), inputJsonText:raw,
    prompt:'<script>instructions</script>', outputs:{result:'output-only'},logs:'log-only'
  };
  const html = drawer.tabContent({id:'ai',type:'ai'},result,run,'input');
  assert.match(html,/9007199254740993/);
  assert.match(html,/1e400/);
  assert.match(html,/&lt;img/);
  assert.match(html,/&lt;script&gt;instructions&lt;\/script&gt;/);
  assert.doesNotMatch(html,/9007199254740992|<img|<script|output-only|log-only/);
  const formatted = html.match(/^<pre>([\s\S]*?)<\/pre>/)[1].replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => ({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[entity]));
  assert.match(formatted, /^\{\n  "data": \{\n    "large": 9007199254740993,/);
  assert.deepEqual(JSON.parse(formatted), JSON.parse(raw));
});

test('Input supports object JSON and legacy named inputs', () => {
  const json = drawer.tabContent(cmd,{inputJson:{data:{text:'json-input'}}},run,'input');
  assert.match(json,/json-input/);
  const legacy = drawer.tabContent({type:'develop'},{inputs:{changes:'legacy-input'}},run,'input');
  assert.match(legacy,/legacy-input/);
  assert.doesNotThrow(() => drawer.tabContent(cmd,{},run,'input'));
});
test('Text Input displays the literal snapshot text with whitespace and HTML escaping', () => {
  const literal = '  {{branch}}\n<script>example</script>\n';
  const html = drawer.tabContent({id:'text',type:'text',text:literal},{inputs:{branch:'must-not-substitute'},inputJson:{data:'unused'}},run,'input');
  assert.equal(html,'<pre>  {{branch}}\n&lt;script&gt;example&lt;/script&gt;\n</pre>');
  assert.equal(drawer.tabContent({type:'text',text:''},{},run,'input'),'<pre></pre>');
});

test('Output displays named results without replacing them with execution logs', () => {
  const html = drawer.tabContent(cmd,{
    status:'error',outputs:{report:'<svg onload=alert(1)>',empty:'',exitCode:'7'},
    inputJson:{data:{value:'input-only'}},logs:'log-only',diff:'block-diff'
  },run,'output');
  assert.match(html,/report/);
  assert.match(html,/&lt;svg/);
  assert.match(html,/exitCode/);
  assert.match(html,/7/);
  assert.doesNotMatch(html,/<svg|input-only|log-only/);
  assert.doesNotThrow(() => drawer.tabContent(cmd,{status:'waiting'},run,'output'));
});

test('terminal CMD Logs keep stdout separate and retain stderr diagnostics', () => {
  const html = drawer.tabContent(cmd,{
    status:'error',stdout:'stdout-only <b>',stderr:'stderr-only <script>',
    logs:'mixed-log-must-not-replace-stdout',outputs:{report:'output-only'}
  },run,'logs');
  assert.match(html,/stdout-only &lt;b&gt;/);
  assert.match(html,/stderr-only &lt;script&gt;/);
  assert.doesNotMatch(html,/<script|<b>|mixed-log-must-not-replace-stdout|output-only/);

  for (const status of ['success','error','cancelled','interrupted','skipped']) {
    const empty = drawer.tabContent(cmd,{status,stdout:'',logs:'stderr-in-mixed-log'},run,'logs');
    assert.doesNotMatch(empty,/stderr-in-mixed-log/,status);
  }
});

test('running CMD and AI Logs show the current executor journal', () => {
  for (const status of ['waiting','running']) {
    const html = drawer.tabContent(cmd,{status,logs:'live-log <img>'},run,'logs');
    assert.match(html,/live-log &lt;img&gt;/);
    assert.doesNotMatch(html,/<img>/);
  }
  const ai = drawer.tabContent({type:'ai'},{status:'success',logs:'model-log',outputs:{result:'model-output'}},run,'logs');
  assert.match(ai,/model-log/);
  assert.doesNotMatch(ai,/model-output/);
});

test('drawer resize remains usable without escaping the available editor height', () => {
  assert.equal(drawer.clampHeight(300,600),300);
  assert.equal(drawer.clampHeight(-100,600),180);
  assert.equal(drawer.clampHeight(900,600),564);
  assert.equal(drawer.clampHeight(300,180),144);
  assert.equal(drawer.clampHeight(300,0),1);
});

// A bounded control fixture, not a browser/layout emulator. It reads the actual
// rendered button attributes and dispatches the component's real handlers.
function controls() {
  const document = {activeElement:null};
  const selections = [], cancellations = [];
  let closes = 0;
  function element(attributes = {}) {
    const classes = new Set((attributes.class || '').split(' ').filter(Boolean));
    const captures = new Set();
    return {
      attributes, innerHTML:'', scrollTop:0, style:{}, hidden:false, ownerDocument:document,
      dataset:Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith('data-')).map(([name,value]) => [name.slice(5).replace(/-([a-z])/g,(_,letter) => letter.toUpperCase()),value])),
      classList:{add:name => classes.add(name),remove:name => classes.delete(name),toggle(name,on) { on ? classes.add(name) : classes.delete(name); }},
      setAttribute(name,value) { this.attributes[name] = value; },
      hasAttribute(name) { return Object.hasOwn(this.attributes,name); },
      focus() { document.activeElement = this; },
      closest(selector) {
        if (selector === 'button') return this;
        if (selector === '[data-run-tab]') return this.hasAttribute('data-run-tab') ? this : null;
        throw new Error(`Unexpected closest selector: ${selector}`);
      },
      setPointerCapture:id => captures.add(id),
      hasPointerCapture:id => captures.has(id),
      releasePointerCapture:id => captures.delete(id),
      querySelectorAll(selector) {
        const match = /^\[(data-run-(?:tab|node))\]$/.exec(selector);
        assert.ok(match,`supported selector: ${selector}`);
        return [...this.innerHTML.matchAll(/<button\b([^>]*)>/g)].map(([,text]) => {
          const attrs = Object.fromEntries([...text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value]) => [name,value || '']));
          return element(attrs);
        }).filter(button => button.hasAttribute(match[1]));
      }
    };
  }
  const root = element(), parts = new Map();
  root.parentElement = {clientHeight:600};
  root.getBoundingClientRect = () => ({height:parseFloat(root.style.height) || 235});
  root.querySelector = selector => {
    assert.match(selector,/^\.run-(?:header|steps|output|resize)$/);
    assert.ok(root.innerHTML.includes(`class="${selector.slice(1)}"`),`rendered ${selector}`);
    if (!parts.has(selector)) parts.set(selector,element());
    return parts.get(selector);
  };
  // create() retains these same tab controls, just as the browser does.
  const queryButtons = root.querySelectorAll.bind(root);
  let tabs;
  root.querySelectorAll = selector => selector === '[data-run-tab]' ? tabs ||= queryButtons(selector) : queryButtons(selector);
  const component = drawer.create(root,{
    statusChip:status => `<span>${status}</span>`,
    statusNames:{success:'Успешно',running:'Выполнение',waiting:'Ожидание',error:'Ошибка'},
    formatTime:value => value || '',
    onSelect:id => selections.push(id),onCancel:id => cancellations.push(id),onClose:() => closes++
  });
  const event = values => ({preventDefault() {},...values});
  const click = target => root.onclick({target});
  const nodeButton = id => parts.get('.run-steps').querySelectorAll('[data-run-node]').find(button => button.dataset.runNode === id);
  return {root,component,parts,tabs,event,click,nodeButton,selections,cancellations,get closes() { return closes; }};
}

function exampleRun() {
  return {
    id:'live-run',pipelineName:'Pipeline',status:'running',createdAt:'2026-11-22',
    snapshot:{nodes:[cmd,{id:'ai',type:'ai',name:'Review'}]},
    nodes:{cmd:{status:'success',outputs:{stdout:'one'},stdout:'one'},ai:{status:'running',logs:'first line'}}
  };
}

function chooseAttempt(f,value) {
  assert.match(f.parts.get('.run-output').innerHTML,/data-run-attempt/);
  f.root.onchange({target:{value:String(value),hasAttribute:name => name === 'data-run-attempt'}});
}

function loopRun() {
  const result = exampleRun();
  result.iteration = 2;
  result.error = 'Current run error';
  result.diff = 'Current run diff';
  result.nodes.ai = {status:'running',iteration:2,inputJsonText:'{"data":{"task":"current input"}}',outputs:{verdict:'REWORK',feedback:'current feedback'},logs:'current log'};
  result.attempts = {ai:[{status:'success',iteration:1,inputJsonText:'{"data":{"large":9007199254740993,"task":"first input"}}',outputs:{verdict:'REWORK',feedback:'first feedback'},logs:'first log',diff:'first diff'}]};
  return result;
}

test('archived attempt shows its exact inputs, outputs and logs without current run error or diff', () => {
  const f = controls(), run = loopRun();
  f.component.update(run);
  f.component.selectNode('ai');
  chooseAttempt(f,1);
  const output = f.parts.get('.run-output');
  assert.equal(f.component.attempt,1);
  assert.match(output.innerHTML,/first feedback/);
  assert.match(output.innerHTML,/first diff/);
  assert.match(output.innerHTML,/попытка 1/);
  assert.doesNotMatch(output.innerHTML,/current feedback|Current run error|Current run diff/);
  f.click(f.tabs.find(button => button.dataset.runTab === 'input'));
  assert.match(output.innerHTML,/9007199254740993/);
  assert.match(output.innerHTML,/first input/);
  assert.doesNotMatch(output.innerHTML,/current input|9007199254740992/);
  f.click(f.tabs.find(button => button.dataset.runTab === 'logs'));
  assert.match(output.innerHTML,/first log/);
  assert.doesNotMatch(output.innerHTML,/current log/);
  assert.match(f.parts.get('.run-steps').innerHTML,/class="run-step running active"/,'graph selection keeps the current state');
});

test('explicit archived selection survives another iteration and current selection follows live updates', () => {
  const f = controls(), run = loopRun();
  f.component.update(run);
  f.component.selectNode('ai');
  chooseAttempt(f,1);
  const output = f.parts.get('.run-output');
  output.scrollTop = 37;
  run.attempts.ai.push({...run.nodes.ai,status:'success'});
  run.iteration = 3;
  run.nodes.ai = {status:'running',iteration:3,outputs:{feedback:'third feedback'},logs:'third log'};
  f.component.update(structuredClone(run));
  assert.equal(f.component.attempt,1);
  assert.match(output.innerHTML,/first feedback/);
  assert.doesNotMatch(output.innerHTML,/third feedback/);
  assert.equal(output.scrollTop,37);
  assert.match(output.innerHTML,/<option value="1" selected>/);
  chooseAttempt(f,'current');
  assert.equal(f.component.attempt,null);
  assert.match(output.innerHTML,/third feedback/);
  assert.match(output.innerHTML,/попытка 3/);
  assert.match(output.innerHTML,/Current run error/);
  assert.equal(output.scrollTop,0);
  run.nodes.ai.outputs.feedback = 'updated current feedback';
  f.component.update(structuredClone(run));
  assert.match(output.innerHTML,/updated current feedback/);
});

test('attempt selection resets for a different node or run and cannot redirect cancellation', () => {
  const f = controls(), run = loopRun();
  f.component.update(run);
  f.component.selectNode('ai');
  chooseAttempt(f,1);
  const cancel = {dataset:{},hasAttribute:name => name === 'data-run-cancel',closest() { return this; }};
  f.click(cancel);
  assert.deepEqual(f.cancellations,[run.id]);
  chooseAttempt(f,99);
  assert.equal(f.component.attempt,1,'unknown attempts are ignored');
  f.component.selectNode('cmd');
  assert.equal(f.component.attempt,null);
  assert.doesNotMatch(f.parts.get('.run-output').innerHTML,/data-run-attempt/);
  f.component.selectNode('ai');
  assert.equal(f.component.attempt,null);
  chooseAttempt(f,1);
  f.component.update({...loopRun(),id:'other-run'});
  assert.equal(f.component.attempt,null);
  assert.equal(f.component.nodeId,'cmd');
});

test('an archived failed attempt retains its own error', () => {
  const f = controls(), run = loopRun();
  run.attempts.ai[0].status = 'error';
  run.attempts.ai[0].error = 'Historical failure <script>';
  f.component.update(run);
  f.component.selectNode('ai');
  chooseAttempt(f,1);
  assert.match(f.parts.get('.run-output').innerHTML,/Historical failure &lt;script&gt;/);
  assert.doesNotMatch(f.parts.get('.run-output').innerHTML,/Current run error|<script>/);
});

test('selection, active tab, scroll and pointer resize survive live run updates', () => {
  const f = controls(), run = exampleRun();
  f.component.update(run);
  assert.equal(f.component.nodeId,'cmd');
  assert.equal(f.component.tab,'output');
  f.click(f.nodeButton('ai'));
  f.click(f.tabs.find(button => button.dataset.runTab === 'logs'));
  const output = f.parts.get('.run-output'), handle = f.parts.get('.run-resize');
  output.scrollTop = 61;
  handle.onpointerdown(f.event({button:0,pointerId:7,clientY:300}));
  handle.onpointermove(f.event({pointerId:7,clientY:220}));
  assert.equal(f.root.style.height,'315px');
  assert.equal(handle.hasPointerCapture(7),true);

  run.nodes.ai.logs += '\nsecond line';
  f.component.update(structuredClone(run));
  assert.equal(f.component.nodeId,'ai');
  assert.equal(f.component.tab,'logs');
  assert.equal(output.scrollTop,61);
  assert.equal(f.root.style.height,'315px');
  assert.equal(f.parts.get('.run-resize'),handle);
  assert.match(output.innerHTML,/second line/);
  handle.onpointermove(f.event({pointerId:7,clientY:150}));
  assert.equal(f.root.style.height,'385px');
  handle.onpointercancel(f.event({pointerId:7}));
  assert.equal(handle.hasPointerCapture(7),false);
  handle.onpointermove(f.event({pointerId:7,clientY:0}));
  assert.equal(f.root.style.height,'385px');

  const next = exampleRun(); next.id = 'another-run';
  f.component.update(next);
  assert.equal(f.component.nodeId,'cmd');
  assert.equal(f.component.tab,'output');
  assert.equal(output.scrollTop,0);
});

test('tabs and resize handle work from the keyboard and stay within the editor', () => {
  const f = controls(); f.component.update(exampleRun());
  const outputTab = f.tabs.find(button => button.dataset.runTab === 'output');
  f.root.onkeydown(f.event({target:outputTab,key:'ArrowRight'}));
  assert.equal(f.component.tab,'logs');
  assert.equal(f.tabs[2].attributes['aria-selected'],'true');
  assert.equal(f.tabs[2].tabIndex,0);
  assert.equal(f.tabs[1].tabIndex,-1);
  assert.equal(f.root.ownerDocument.activeElement,f.tabs[2]);
  assert.equal(f.parts.get('.run-output').attributes['aria-labelledby'],'run-tab-logs');

  const handle = f.parts.get('.run-resize');
  handle.onkeydown(f.event({key:'End'}));
  assert.equal(f.root.style.height,'564px');
  handle.onkeydown(f.event({key:'Home'}));
  assert.equal(f.root.style.height,'180px');
  handle.onkeydown(f.event({key:'ArrowUp'}));
  assert.equal(f.root.style.height,'204px');
  f.root.parentElement.clientHeight = 200;
  f.component.update(exampleRun());
  assert.equal(f.root.style.height,'164px');
  assert.equal(handle.attributes['aria-valuemax'],'164');
  handle.ondblclick();
  assert.equal(f.root.style.height,'');
});

test('close and cancel controls retain their callbacks and hidden state', () => {
  const f = controls(); f.component.update(exampleRun());
  const button = attribute => ({dataset:{},hasAttribute:name => name === attribute,closest() { return this; }});
  f.click(button('data-run-cancel'));
  assert.deepEqual(f.cancellations,['live-run']);
  f.click(button('data-run-close'));
  assert.equal(f.closes,1);
  assert.equal(f.root.hidden,true);
  f.component.update(exampleRun(),false);
  assert.equal(f.root.hidden,true);
});

test('condition history shows selected branch and deliberately skipped blocks', () => {
  const chosen = drawer.tabContent({type:'condition'},{branch:'no',outputs:{yes:'false',no:'true'}},run,'output');
  assert.match(chosen,/Выбран выход no/);
  const skipped = drawer.tabContent(cmd,{status:'skipped',skipReason:'branch'},run,'output');
  assert.match(skipped,/Ветка не выбрана условием; блок не выполнялся/);
});

test('prepared request raw JSON retains exact tokens and escapes HTML in Input',()=>{
 const raw='{"body":{"number":9007199254740993,"exponent":1e400,"html":"<script>"}}';
 const html=drawer.tabContent({type:'ai'},{preparedRequest:JSON.parse(raw),preparedRequestText:raw},run,'input');
 assert.match(html,/9007199254740993/);assert.match(html,/1e400/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/9007199254740992|<script>/);
});

test('summary polling retains full historical run and archived selection, fetching details only on revision change',async()=>{
 const f=controls(),historical=loopRun();historical.status='success';historical.revision=7;
 f.component.update(historical);f.component.selectNode('ai');chooseAttempt(f,1);
 const calls=[];let summary={id:historical.id,status:'success',revision:7,createdAt:historical.createdAt};
 const pollContext=vm.createContext({setTimeout:()=>0,clearTimeout(){}});
 vm.runInContext(source.slice(0,source.indexOf("\n$$('[data-icon]')")),pollContext);
 pollContext.fixture=historical;pollContext.component=f.component;
 pollContext.apiFixture=async path=>{calls.push(path);return path==='/runs?view=summary'?[summary]:{...historical,revision:8};};
 vm.runInContext(`ready=true;snapshotRun=fixture;api=apiFixture;view='editor';renderHeader=()=>{};renderNodes=()=>{};renderInspector=()=>{};renderRunDrawer=()=>component.update(snapshotRun);showError=error=>{throw error;};`,pollContext);
 await vm.runInContext('pollRuns()',pollContext);
 assert.equal(vm.runInContext('snapshotRun.snapshot.nodes.length',pollContext),historical.snapshot.nodes.length);assert.equal(f.component.attempt,1);assert.deepEqual(calls,['/runs?view=summary']);
 summary={...summary,revision:8};await vm.runInContext('pollRuns()',pollContext);
 assert.equal(vm.runInContext('snapshotRun.revision',pollContext),8);assert.equal(f.component.attempt,1);assert.match(f.parts.get('.run-output').innerHTML,/first feedback/);assert.deepEqual(calls,['/runs?view=summary','/runs?view=summary',`/runs/${historical.id}`]);
});

test('pausing run keeps polling live logs without a checkpoint revision change',async()=>{
 const live=loopRun();live.status='pausing';live.revision=9;
 const calls=[],delays=[];
 const context=vm.createContext({setTimeout:(_,delay)=>{delays.push(delay);return 0;},clearTimeout(){}});
 vm.runInContext(source.slice(0,source.indexOf("\n$$('[data-icon]')")),context);
 context.fixture=live;
 context.apiFixture=async path=>{calls.push(path);return path==='/runs?view=summary'?[{id:live.id,status:'pausing',revision:9}]:{...live,nodes:{...live.nodes,ai:{...live.nodes.ai,logs:'new output while draining'}}};};
 vm.runInContext(`ready=true;snapshotRun=fixture;api=apiFixture;view='editor';renderHeader=()=>{};renderNodes=()=>{};renderInspector=()=>{};renderRunDrawer=()=>{};showError=error=>{throw error;};`,context);
 await vm.runInContext('pollRuns()',context);
 assert.deepEqual(calls,['/runs?view=summary',`/runs/${live.id}`]);
 assert.equal(vm.runInContext('snapshotRun.nodes.ai.logs',context),'new output while draining');
 assert.equal(delays.at(-1),800);
});

test('ChatGPT usage management link belongs only to the paused attempt', () => {
  const ui = controls(), run = loopRun();
  run.status = 'paused';
  run.nodes.ai.attemptId = 'limit';
  run.nodes.ai.error = 'ChatGPT: лимит';
  run.controlOutcomes = [{kind:'chatgpt_usage_limit',nodeId:'ai',attemptId:'limit'}];
  ui.component.update(run);
  ui.component.selectNode('ai');
  const output = ui.parts.get('.run-output');
  assert.match(output.innerHTML,/href="https:\/\/chatgpt\.com\/settings\/usage"/);
  chooseAttempt(ui,1);
  assert.doesNotMatch(output.innerHTML,/chatgpt\.com/);
});
