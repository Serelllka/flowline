const test = require('node:test');
const assert = require('node:assert/strict');
const inspector = require('./inspector-tabs.js');

function fixture(type='ai') {
  const tabs = [...inspector.bar().matchAll(/data-inspector-tab="(\w+)"/g)].map(([,key]) => ({
    dataset:{inspectorTab:key},setAttribute(name,value){this[name] = value;},focus(){this.focused = true;}
  }));
  const elements = Object.fromEntries(['block-settings','block-preview','node-name','block-actions','preview-fields','inspect-run'].map(key => ['#'+key,{setAttribute(name,value){this[name]=value;}}]));
  const panel = {querySelector:id => elements[id],querySelectorAll:() => tabs};
  const node = {id:'target',type,outputs:[{name:'answer'}],prompt:'Review {{source.code}}',inputJson:'{}'};
  const pipeline = {id:'pipeline',nodes:[node]};
  const options = {
    node,pipeline,sources:[{nodeName:'Code <1>',name:'code',nodeId:'source'}],
    context:{repositoryId:'repo',repository:'App',branch:'main'},formatJSON:x=>x,
    history:()=>[], statusNames:{success:'Готово'},formatTime:x=>x
  };
  return {options,node,panel,tabs,elements,body:elements['#block-preview'],target:elements['#preview-fields']};
}

test('Text preview needs no remote input and leaves draft settings intact', () => {
  const {options,node,panel,tabs,body,target,elements} = fixture('text');
  node.text = '<script>literal {{context}}</script>';
  const before = JSON.stringify(node);
  const component = inspector.bind(panel,options);
  assert.equal(component.tab,'settings');
  assert.equal(body.hidden,true);
  tabs[0].onkeydown({key:'ArrowRight',preventDefault(){}});
  assert.equal(tabs[1].focused,true);
  assert.equal(tabs[1]['aria-selected'],'true');
  assert.match(target.innerHTML,/Входов нет/);
  assert.match(body.innerHTML,/Предпросмотр · черновик/);
  assert.equal(elements['#block-settings'].hidden,true);
  assert.equal(elements['#block-actions'].hidden,true);
  tabs[2].onclick();
  assert.match(target.innerHTML,/&lt;script&gt;literal \{\{context\}\}/);
  tabs[3].onclick();
  assert.match(target.innerHTML,/нет логов/);
  tabs[0].onclick();
  assert.equal(elements['#block-settings'].hidden,false);
  assert.equal(elements['#block-actions'].hidden,false);
  assert.equal(JSON.stringify(node),before);
});

test('preview resolves human names and sections without service fields or stale results',async () => {
  const {options,panel,tabs,target} = fixture();
  let resolve;
  options.load = () => new Promise(done => {resolve=done;});
  inspector.bind(panel,options);
  tabs[1].onclick();
  const data = {nodes:[{nodeId:'target',sections:{projectContext:{instructions:'<instruction>'},inputJsonTemplate:'{}',artifacts:{Spec:{version:3,content:'<doc>'}}},unresolved:['internal-id']}]};
  resolve(data);
  await new Promise(done=>setImmediate(done));
  assert.match(target.innerHTML,/Review «Code &lt;1&gt; \/ code»/);
  assert.match(target.innerHTML,/&lt;instruction&gt;/);
  assert.match(target.innerHTML,/Spec · версия 3/);
  assert.match(target.innerHTML,/&lt;doc&gt;/);
  assert.doesNotMatch(target.innerHTML,/inputJsonTemplate|internal-id|source\.code|<doc>|\{\}/);
  tabs[0].onclick();
  tabs[1].onclick();
  tabs[2].onclick();
  resolve(data);
  await new Promise(done=>setImmediate(done));
  assert.match(target.innerHTML,/answer/);
  assert.doesNotMatch(target.innerHTML,/Spec|instruction/);
});

test('preview offers only snapshots from this pipeline and opens them explicitly', () => {
  const {options,panel,tabs,elements,body} = fixture();
  const calls = [];
  options.history = () => [{id:'run-1',pipelineId:'pipeline',status:'success',createdAt:'yesterday'},{id:'other',pipelineId:'elsewhere'}];
  options.openRun = (...args) => calls.push(args);
  inspector.bind(panel,options);
  tabs[3].onclick();
  assert.match(body.innerHTML,/yesterday · Готово · run-1/);
  assert.doesNotMatch(body.innerHTML,/other/);
  assert.equal(calls.length,0);
  const picker = elements['#inspect-run'];
  picker.value = 'run-1';
  picker.onchange();
  assert.deepEqual(calls[0].slice(0,2),['run-1','logs']);
  assert.ok(calls[0][2]());
  picker.value = 'run-1';
  picker.onchange();
  assert.equal(calls[0][2](),false);
  assert.ok(calls[1][2]());
  tabs[0].onclick();
  assert.equal(calls[1][2](),false);
});

test('editor opens only an explicit matching node and tab from history without editing the draft',async () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync(__dirname+'/app.js','utf8');
  const {panel,tabs,elements,options,node} = fixture();
  const pipeline = {...options.pipeline,edges:[]};
  const calls = [], failures = [];
  const selectedRun = {id:'r',pipelineId:pipeline.id,createdAt:'2026-01-01',snapshot:{nodes:[]}};
  const ctx = vm.createContext({pipeline,panel,node,calls,failures,selectedRun,FlowlineInspectorTabs:inspector,FlowlineGraph:require('./graph.js')});
  const evaluate = script => vm.runInContext(script,ctx);
  evaluate(source.slice(0,source.indexOf("\n$$('[data-icon]')")));
  evaluate(`ready = true; activeId = pipeline.id; pipelines = [pipeline]; runs = [selectedRun];
    clearError = () => {}; showError = error => failures.push(error.message);
    api = async path => {calls.push(path);return selectedRun;};
    showRun = run => {calls.push(run.id);};
    runDrawer = { selectNode:id => calls.push(id),selectTab:tab => calls.push(tab) };
    bindInspectorTabs(panel,node,'settings');`);
  tabs[2].onclick();
  const pick = async () => {
    const picker = elements['#inspect-run'];
    picker.value = selectedRun.id;
    picker.onchange();
    await new Promise(done=>setImmediate(done));
  };
  await pick();
  assert.match(failures[0],/нет выбранного блока/);
  assert.deepEqual(calls,['/runs/r']);
  selectedRun.snapshot.nodes.push({...node,name:'Earlier version'});
  await pick();
  assert.deepEqual(calls,['/runs/r','/runs/r','r','target','output']);
  assert.equal(evaluate('dirty.size'),0);
  assert.equal(node.name,undefined);
});

test('preview resolves stable aliases and pinned versions but keeps the original JSON accessible',()=>{
  const {options,node}=fixture();
  node.inputs={task:{nodeId:'source',outputId:'stable'}};
  options.sources[0].outputId='stable';
  options.sources.push({nodeId:'other',outputId:'stable',name:'code',nodeName:'Other'});
  node.prompt='Check {{task}}. Keep ambiguous {{code}}.';
  node.inputJson='{"description":"{{task}}","n":9007199254740993}';
  options.labels=new Map([['pin',{name:'Критерии <QA>',version:4}]]);
  const html=inspector.preview(options,'input',{sections:{artifacts:{document:{id:'pin',content:'foo',version:4}}}});
  assert.match(html,/Check «Code &lt;1&gt; \/ code». Keep ambiguous {{code}}/);
  assert.match(html,/Критерии &lt;QA&gt; · версия 4/);
  assert.match(html,/artifacts.document.content/);
  assert.match(html,/Исходный шаблон[\s\S]*{{task}}[\s\S]*9007199254740993/);
  assert.doesNotMatch(html,/<QA>/);
});
