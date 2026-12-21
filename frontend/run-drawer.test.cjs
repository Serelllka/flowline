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
  assert.match(html,/Входов нет/);
  assert.equal(html.slice(html.indexOf('<pre>')),'<pre>  {{branch}}\n&lt;script&gt;example&lt;/script&gt;\n</pre>');
  assert.match(drawer.tabContent({type:'text',text:''},{},run,'input'),/Входов нет/);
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
  assert.match(html,/<details class="result-section"><summary>stderr<\/summary>/);
  assert.doesNotMatch(html,/<script|<b>|mixed-log-must-not-replace-stdout|output-only/);

  for (const status of ['success','error','cancelled','interrupted','skipped']) {
    const empty = drawer.tabContent(cmd,{status,stdout:'',logs:'stderr-in-mixed-log'},run,'logs');
    assert.doesNotMatch(empty,/stderr-in-mixed-log/,status);
  }
});

test('successful CMD with only stderr shows the unittest report immediately and retains exit 0', () => {
  const f = controls(), run = exampleRun();
  run.nodes.cmd = {status:'success',exitCode:0,stdout:'',stderr:'Ran 17 tests <suite>\nOK\n'};
  f.component.update(run);
  f.click(f.nodeButton('cmd'));
  f.click(f.tabs.find(button => button.dataset.runTab === 'logs'));
  const html = f.parts.get('.run-output').innerHTML;
  assert.match(html,/exit 0/);
  assert.match(html,/stderr[\s\S]*Ran 17 tests &lt;suite&gt;\nOK/);
  assert.doesNotMatch(html,/stdout пуст|<details|<suite>/);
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
function controls(onContinue) {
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
    onSelect:id => selections.push(id),onCancel:id => cancellations.push(id),onClose:() => closes++,onContinue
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
  assert.equal(f.component.nodeId,'ai');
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
  assert.equal(f.component.nodeId,'ai');
  assert.equal(f.component.tab,'output');
  f.click(f.nodeButton('cmd'));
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
  assert.equal(f.component.nodeId,'ai');
  assert.equal(f.component.tab,'output');
  assert.equal(output.scrollTop,0);
});

test('tabs and resize handle work from the keyboard and stay within the editor', () => {
  const f = controls(); f.component.update(exampleRun());
  const outputTab = f.tabs.find(button => button.dataset.runTab === 'output');
  f.root.onkeydown(f.event({target:outputTab,key:'ArrowRight'}));
  assert.equal(f.component.tab,'logs');
  const logs = f.tabs.find(button => button.dataset.runTab === 'logs');
  assert.equal(logs.attributes['aria-selected'],'true');
  assert.equal(logs.tabIndex,0);
  assert.equal(outputTab.tabIndex,-1);
  assert.equal(f.root.ownerDocument.activeElement,logs);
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

test('opening a failed run reveals its failing node and keeps manual selection until reopening', () => {
  const ui = controls(), run = exampleRun();
  run.status = 'error';
  run.nodes.ai = {status:'error',error:'Review failed <script>'};
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'ai');
  assert.match(ui.parts.get('.run-output').innerHTML,/Review failed &lt;script&gt;/);
  assert.equal(ui.nodeButton('ai').attributes['aria-pressed'],'true');
  ui.click(ui.nodeButton('cmd'));
  ui.component.update(structuredClone(run));
  assert.equal(ui.component.nodeId,'cmd');
  ui.component.update(run,true,true);
  assert.equal(ui.component.nodeId,'ai');
});

test('history scopes runs by stable pipeline ID and keeps run identities inside details', () => {
  const scope = vm.createContext({rows:[
    {pipelineId:'first',pipelineName:'<Old name>',id:'one',createdAt:'2026-01-03',status:'success'},
    {pipelineId:'second',pipelineName:'New name',id:'two',createdAt:'2026-01-01',status:'success'},
    {pipelineId:'first',pipelineName:'New name',id:'three',parentRunId:'one',createdAt:'2026-01-02',status:'error'}
  ],icon:()=>''});
  vm.runInContext(source.slice(0,source.indexOf("\n$$('[data-icon]')")),scope);
  vm.runInContext('runs=rows',scope);
  assert.equal(vm.runInContext("historyRuns('first').map(r=>r.id).join()",scope),'one,three');
  assert.equal(vm.runInContext("historyRuns('missing').length",scope),0);
  assert.equal(vm.runInContext("historyRuns('').length",scope),3);
  assert.match(vm.runInContext("historyRow(rows[0],new Set())",scope),/<summary>&lt;Old name&gt;<\/summary>/);
  const html = vm.runInContext("historyRow(rows[2],new Set(['three']))",scope);
  assert.match(html,/<details data-history-id="three" open>[\s\S]*ID · three[\s\S]*<\/details>/);
  assert.match(html,/data-run-detail="one">Исходный запуск/);
  assert.match(html,/data-compare-run="three"/);
});

test('successful run selects the terminal step by edges and respects a manual selection', () => {
  const ui = controls(), run = exampleRun();
  run.snapshot.nodes = ['start','report','check','lint'].map(id => ({...cmd,id,name:id}));
  run.snapshot.edges = [
    {from:'start',to:'check'}, {from:'start',to:'lint'}, {from:'check',to:'report'}, {from:'lint',to:'report'},
    {from:'report',to:'start',loop:true}
  ];
  run.nodes = Object.fromEntries(run.snapshot.nodes.map(({id}) => [id,{status:'success'}]));
  run.status = 'success';
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'report');
  ui.click(ui.nodeButton('lint'));
  ui.component.update(structuredClone(run));
  assert.equal(ui.component.nodeId,'lint');
  ui.component.update({...run,status:'running',id:'live',nodes:{...run.nodes,start:{status:'running'}}});
  assert.equal(ui.component.nodeId,'start');
  ui.component.update({...run,id:'live'});
  assert.equal(ui.component.nodeId,'report');
  ui.component.update({...run,id:'failed',status:'error',nodes:{...run.nodes,check:{status:'error'}}});
  assert.equal(ui.component.nodeId,'check');
});

test('named JSON strings have a precise formatted preview and escaped raw value only in Output', () => {
  const raw = '  {"n":9007199254740993,"large":1e400,"text":"<script>"}\n';
  const result = {status:'success',outputs:{'<report>':raw,items:'\n[1,2]\r\n',other:'{broken'},stdout:raw,inputJsonText:'{"x":"[1,2]"}'};
  const before = structuredClone(result);
  const html = drawer.tabContent(cmd,result,run,'output');
  assert.match(html,/&lt;report&gt;/);
  assert.match(html,/\{\n  &quot;n&quot;: 9007199254740993,\n  &quot;large&quot;: 1e400/);
  assert.match(html,/\[\n  1,\n  2\n\]/);
  assert.ok(html.includes('<span>\n[1,2]&#13;\n</span>'));
  assert.match(html,/\{broken/);
  assert.doesNotMatch(html,/<script>|<report>|9007199254740992/);
  assert.ok(html.includes(raw.replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')));
  assert.equal(drawer.tabContent(cmd,result,run,'logs'),'<pre>'+raw.replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</pre>');
  assert.match(drawer.tabContent(cmd,result,run,'input'),/&quot;\[1,2\]&quot;/);
  assert.deepEqual(result,before);
});

test('WaitDelay retains the error, original diagnostics and logs without blaming another step', () => {
  const ui = controls(), run = exampleRun();
  run.status = 'error';
  run.error = 'process failed (exit 0): exec: WaitDelay expired before I/O complete <script>';
  run.nodes.cmd = {status:'error',iteration:3,error:run.error,exitCode:0,stdout:'partial'};
  run.nodes.ai = {status:'success',exitCode:0};
  ui.component.update(run);
  const output = ui.parts.get('.run-output');
  assert.match(output.innerHTML,/Ошибка · попытка 3<\/span>/);
  assert.match(output.innerHTML,/кодом 0/);
  assert.match(output.innerHTML,/неполным/);
  assert.match(output.innerHTML,/<details[^>]*><summary>Технические подробности<\/summary><pre>process failed \(exit 0\): exec: WaitDelay expired before I\/O complete &lt;script&gt;<\/pre>/);
  ui.click(ui.tabs.find(button => button.dataset.runTab === 'logs'));
  assert.match(output.innerHTML,/<pre>partial<\/pre>/);
  ui.component.selectNode('ai');
  assert.doesNotMatch(output.innerHTML,/WaitDelay|неполным/);
  assert.match(output.innerHTML,/Успешно · exit 0/);
});

test('paused run continues at the ready step using the pause checkpoint and keeps explicit choices', () => {
  const calls = [], ui = controls((run,id,result) => calls.push([id,result.inputCheckpointId || run.checkpointId]));
  const run = exampleRun();
  run.snapshot.nodes[1] = {...cmd,id:'next',name:'Next'};
  run.snapshot.edges = [{from:'cmd',to:'next'}];
  run.status = 'paused';
  run.checkpointId = 'pause';
  run.nodes = {cmd:{status:'success',inputCheckpointId:'before'},next:{status:'waiting'}};
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'next');
  assert.match(ui.parts.get('.run-header').innerHTML,/data-run-continue/);
  assert.deepEqual(calls,[]);
  ui.click({dataset:{},hasAttribute:name => name === 'data-run-continue',closest() { return this; }});
  assert.deepEqual(calls,[['next','pause']]);
  const live = {...run,id:'live',status:'running',nodes:{cmd:{status:'running'},next:{status:'waiting'}}};
  ui.component.update(live);
  assert.equal(ui.component.nodeId,'cmd');
  ui.component.update({...run,id:'live'});
  assert.equal(ui.component.nodeId,'next');
  ui.component.update(live);
  ui.click(ui.nodeButton('cmd'));
  ui.component.update({...run,id:'live'});
  assert.equal(ui.component.nodeId,'cmd');
  ui.component.update({...run,id:'live',status:'success',nodes:{cmd:{status:'success'},next:{status:'success'}}});
  assert.equal(ui.component.nodeId,'cmd');
});

test('paused selection ignores waiting steps behind an unfinished dependency or unselected branch', () => {
  const ui = controls(), run = exampleRun();
  run.status = 'paused';
  run.snapshot.nodes = ['condition','join','wrong','right'].map(id => ({...cmd,id,name:id}));
  run.snapshot.nodes[0].type = 'condition';
  run.snapshot.edges = [
    {from:'condition',to:'wrong',branch:'no'}, {from:'condition',to:'right',branch:'yes'},
    {from:'condition',to:'join'}, {from:'right',to:'join'}
  ];
  run.nodes = {condition:{status:'success',branch:'yes'},join:{status:'waiting'},wrong:{status:'waiting'},right:{status:'waiting'}};
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'right');
  run.nodes.join.status = 'error';
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'join');
});

test('pause can resume at a join with a skipped branch, but not a pending repeat or a failed dependency', () => {
  const ui = controls(), run = exampleRun();
  run.status = 'paused';
  run.snapshot.nodes = ['done','other','gate','join','independent'].map(id => ({...cmd,id,name:id}));
  run.snapshot.edges = [
    {from:'done',to:'join'}, {from:'other',to:'join'}, {from:'gate',to:'join',branch:'yes'},
    {from:'gate',to:'done',loop:true,branch:'no'}
  ];
  run.nodes = {done:{status:'success'},other:{status:'skipped',skipReason:'branch'},gate:{status:'success',branch:'yes'},
    join:{status:'waiting'},independent:{status:'waiting'}};
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'join');
  run.nodes.other.skipReason='dependency';
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'independent');
  run.nodes.other.skipReason='branch';
  run.nodes.gate.branch='no';
  ui.component.update(run);
  assert.equal(ui.component.nodeId,'independent');
});

test('only the guardian diagnostic explains a CMD exit 125 and preserves raw stderr', () => {
  const ui = controls(), run = exampleRun();
  const marker = 'process exited while descendants were still running';
  run.status = 'error';
  run.nodes = {cmd:{status:'error',exitCode:125,error:'process failed (exit 125)',stderr:'<script>\n'+marker+'\n'}};
  ui.component.update(run);
  const output = ui.parts.get('.run-output');
  assert.match(output.innerHTML,/Ошибка · exit 125/);
  assert.match(output.innerHTML,/дочерние процессы/);
  assert.match(output.innerHTML,/Технические подробности/);
  assert.match(output.innerHTML,/process failed \(exit 125\)/);
  assert.ok(output.innerHTML.includes(marker));
  assert.doesNotMatch(output.innerHTML,/<script>/);
  ui.click(ui.tabs.find(button => button.dataset.runTab === 'logs'));
  assert.ok(output.innerHTML.includes('stderr</strong><pre>&lt;script&gt;\n'+marker));
  assert.doesNotMatch(output.innerHTML,/stdout пуст|<script>/);
  run.nodes.cmd.stderr = 'application error';
  ui.component.update(run);
  assert.doesNotMatch(output.innerHTML,/дочерние процессы/);
  assert.match(output.innerHTML,/process failed \(exit 125\)/);
  run.nodes.cmd.stderr = 'application message: '+marker;
  ui.component.update(run);
  assert.doesNotMatch(output.innerHTML,/дочерние процессы/);
  run.nodes.cmd.stderr = marker;
  run.nodes.cmd.exitCode = 1;
  ui.component.update(run);
  assert.doesNotMatch(output.innerHTML,/дочерние процессы/);
});

test('snapshot settings show the saved block independently of attempted inputs', () => {
  const ui = controls(), run = loopRun();
  run.snapshot.nodes[1].prompt = '<saved> {{branch}}';
  run.nodes.ai.prompt = 'substituted';
  ui.component.update(run);
  ui.component.selectNode('ai');
  assert.deepEqual(ui.tabs.map(button => button.dataset.runTab),['settings','input','output','logs']);
  ui.component.selectTab('settings');
  const output = ui.parts.get('.run-output');
  assert.match(output.innerHTML,/&lt;saved&gt; \{\{branch\}\}/);
  assert.doesNotMatch(output.innerHTML,/substituted|<saved>|<textarea|<input/);
  ui.component.selectTab('input');
  assert.match(output.innerHTML,/substituted/);
  assert.doesNotMatch(output.innerHTML,/&lt;saved&gt;/);
  chooseAttempt(ui,1);
  ui.component.selectTab('settings');
  ui.component.selectTab('logs');
  assert.match(output.innerHTML,/first log/);
  assert.doesNotMatch(output.innerHTML,/current log/);
});

test('attempt status distinguishes a successful executor from a negative review', () => {
  const ui = controls(), run = loopRun();
  run.snapshot.nodes[1].outputs = [{id:'choice',name:'verdict'}];
  run.snapshot.loop = {endNodeId:'ai',verdictOutputId:'choice'};
  run.nodes.ai.outputs.verdict = 'OK';
  ui.component.update(run);
  ui.component.selectNode('ai');
  const output = ui.parts.get('.run-output');
  assert.match(output.innerHTML,/Вердикт · OK/);
  chooseAttempt(ui,1);
  assert.match(output.innerHTML,/Вердикт · REWORK/);
  assert.match(output.innerHTML,/Выполнение · Успешно/);
  assert.match(output.innerHTML,/1 · REWORK/);
  delete run.snapshot.loop;
  run.snapshot.nodes[1].checkPolicy = {decisionOutputId:'choice'};
  run.attempts.ai[0].outputs.verdict = '{"result":false}';
  ui.component.update(run);
  assert.match(output.innerHTML,/Вердикт · result = false/);
  assert.doesNotMatch(output.innerHTML,/REWORK/);
});
