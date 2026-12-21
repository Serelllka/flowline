const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function editor() {
  const pipeline = {
    id:'test', viewport:{x:10,y:15,zoom:.35}, edges:[{from:'text',to:'a'}],
    nodes:[
      {id:'text',type:'text',text:'Task',name:'Task'},
      {id:'a',type:'develop',executor:'missing',name:'A',prompt:'fallback',promptSource:{nodeId:'text',outputId:'out'},outputs:[{id:'changes',name:'changes'}],x:3100,y:-80},
      {id:'b',type:'ai',executor:'chat',chatgptMode:'model',name:'B'},
      {id:'ready',type:'ai',executor:'cli',name:'OK'},
      {id:'cmd',type:'cmd',command:'pwd'},
      {id:'test',type:'condition'}
    ]
  };
  const chat = {id:'chat',name:'ChatGPT',kind:'chatgpt',available:true,agentAvailable:true};
  const cli = {id:'cli',name:'Local',kind:'codex',available:true};
  const context = vm.createContext({pipeline,chat,cli,FlowlineChatGPT:require('./chatgpt.js'),FlowlineGraph:require('./graph.js')});
  const run = script => vm.runInContext(script,context);
  const source = fs.readFileSync(__dirname+'/app.js','utf8');
  run(source.slice(0,source.indexOf("\n$$('[data-icon]')")));
  run(`renderHeader = renderAll = () => {};
    ready=true; activeId=pipeline.id; pipelines=[pipeline]; executors=[cli,chat];
    const agent={executor:'chat',chatgptMode:'agent',chatgptModel:'a-model'};
    const targets=unresolvedExecutors();`);
  return {run,pipeline,chat,cli};
}

test('run preflight intercepts unresolved AI profiles before validating, saving or running', async () => {
  const {run} = editor();
  assert.equal(run("targets.map(node => node.id).join(',')"),'a,b');
  run("let repair = 0; showExecutorRepair = () => repair++; api = () => { throw Error('unexpected request'); };");
  await run('startRun()');
  assert.equal(run('repair'),1);
  assert.equal(run('dirty.size'),0);
});

test('bulk assignment edits only selected unresolved nodes and preserves prompt sources and outputs', () => {
  const {run,pipeline} = editor();
  const expected = structuredClone(pipeline);
  Object.assign(expected.nodes[1],{executor:'chat',chatgptMode:'agent',chatgptModel:'a-model'});
  assert.equal(run('applyExecutorChoice(pipeline, targets.slice(0,1), agent)'),true);
  assert.deepEqual(pipeline,expected);
  assert.equal(run('revisions.get(activeId)'),1);
  assert.equal(run('unresolvedExecutors().length'),1);
  assert.equal(run("applyExecutorChoice(pipeline,unresolvedExecutors(),{executor:'cli'})"),true);
  assert.equal(run('unresolvedExecutors().length'),0);
  assert.equal(Object.hasOwn(pipeline.nodes[2],'chatgptMode'),false);
  assert.equal(Object.hasOwn(pipeline.nodes[2],'chatgptModel'),false);
});

test('bulk assignment rejects stale selections, unavailable modes, empty models and snapshots atomically', () => {
  for (const change of [
    'chat.agentAvailable=false', 'chat.available=false', 'executors=[cli]', "agent.chatgptModel='  '",
    "targets.push(nodeById('ready'))", 'targets.length=0', 'busy=true',
    'snapshotRun={snapshot:clone(pipeline)}', 'pipelines=[clone(pipeline)]'
  ]) {
    const {run,pipeline} = editor();
    run(change);
    const before = structuredClone(pipeline);
    assert.equal(run('applyExecutorChoice(pipeline,targets,agent)'),false,change);
    assert.deepEqual(pipeline,before);
    assert.equal(run('dirty.size'),0);
  }
});

test('finding a distant node frames it beside the inspector without changing the saved viewport', () => {
  const {run,pipeline} = editor(), before = structuredClone(pipeline);
  run(`const boxes = {'#canvas':{left:100,top:50,width:1200,height:550},'#inspector':{left:900}};
    const document = {querySelector:id => ({hidden:id==='#run-drawer',getBoundingClientRect:()=>boxes[id]})};
    selectNode = id => { selected=id; }; transformWorld = persist => { if(persist) markDirty(); };
    locateNode(nodeById('a'));`);
  assert.equal(run('selected'),'a');
  assert.equal(run('pan.x+(nodeById(selected).x+118)*zoom'),400);
  assert.equal(run('pan.y+(nodeById(selected).y+105)*zoom'),275);
  assert.equal(run('dirty.size'),0);
  assert.deepEqual(pipeline,before);
});
