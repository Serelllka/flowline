const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const loops = require('./loops.js');
const development = require('./development.js');

function pipeline() {
  let id = 0;
  const [developer,tester] = development.templates('codex');
  const value=development.pipeline({name:'Разработка',task:'',developer,tester},prefix => `${prefix}_${++id}`);
  value.nodes.pop();value.edges=value.edges.slice(0,3);
  delete value.nodes[2].checkPolicy;
  value.loop={startNodeId:value.nodes[1].id,endNodeId:value.nodes[2].id,verdictOutputId:value.nodes[2].outputs[0].id,feedbackOutputId:value.nodes[2].outputs[1].id,maxIterations:3};
  return value;
}

test('loop validation accepts the starter and follows output IDs through renames', () => {
  const p = pipeline();
  assert.deepEqual(loops.validate(p,p.loop),[]);
  p.nodes[2].outputs[0].name = 'decision';
  assert.deepEqual(loops.validate(p,p.loop),[]);
  assert.match(loops.form(p,p.loop),/>decision<\/option>/);
  assert.match(loops.edge(p),/data-loop-edge="true"/);
  assert.doesNotMatch(loops.edge(p,true),/role="button"/);
});

test('invalid loop boundaries, outputs, limit and bypass routes are rejected', () => {
  for (const mutate of [
    p => { p.loop.maxIterations = 11; },
    p => { p.loop.maxIterations = 1.5; },
    p => { p.loop.startNodeId = p.nodes[0].id; },
    p => { p.loop.endNodeId = p.loop.startNodeId; },
    p => { p.loop.verdictOutputId = 'missing'; },
    p => { p.loop.feedbackOutputId = p.loop.verdictOutputId; },
    p => { p.edges = p.edges.filter(edge => edge.from !== p.loop.startNodeId); },
    p => { p.nodes.push({id:'bypass',type:'cmd',outputs:[]}); p.edges.push({from:p.loop.startNodeId,to:'bypass'}); }
  ]) {
    const p = pipeline(); mutate(p);
    assert.ok(loops.validate(p,p.loop).length);
  }
});

function editor() {
  const elements = new Map(), calls = [], templates = new Map(), stored = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector,{value:'',hidden:true,innerHTML:'',classList:{add(){},remove(){},toggle(){}},querySelectorAll:() => [],querySelector:selector === "#development-chatgpt" ? element : () => null,dataset:{}});
    return elements.get(selector);
  };
  const source = fs.readFileSync(`${__dirname}/app.js`,'utf8');
  const context = vm.createContext({document:{querySelector:element,querySelectorAll:() => []},crypto,FlowlineChatGPT:require('./chatgpt.js'),FlowlineLoops:loops,FlowlineDevelopment:development,FlowlineGraph:require('./graph.js'),icon:() => '',requestAnimationFrame:fn => fn(),setTimeout:() => 0,clearTimeout(){}});
  const run = code => vm.runInContext(code,context);
  run(source.slice(0,source.indexOf("\n$$('[data-icon]')")));
  run(`ready = true; executors = [{id:'codex',name:'Codex',available:true}];
    renderHeader = () => {}; renderAll = () => {}; toast = () => {}; fitCanvas = () => {};
    setBusy = value => { busy = value; }; openPipeline = id => { if (!busy) activeId = id; };
    getTemplateManager = () => ({hydrate() {}});`);
  let failPipeline = false;
  context.testAPI = async (path,options = {}) => {
    calls.push({path,method:options.method || 'GET',body:options.body && JSON.parse(options.body)});
    if (path === '/chatgpt/models') return {models:[{id:'dev',name:'Developer'}]};
    if (path === '/templates') return [...templates.values()];
    const body = JSON.parse(options.body);
    if (path.startsWith('/templates/')) templates.set(body.id,body);
    else if (path.startsWith('/pipelines/')) {
      if (failPipeline) throw new Error('disk unavailable');
      stored.set(body.id,body);
    } else throw new Error(`Unexpected API ${path}`);
    return body;
  };
  run('api = testAPI;');
  return {run,element,calls,templates,stored,setFailure(value) { failPipeline = value; },async submit() { await element('#development-form').onsubmit({preventDefault(){}}); }};
}

test('role installation creates abstract templates once and preserves user edits', async () => {
  const ui = editor();
  ui.run('developmentModal(true);');
  ui.element('#development-executor').value = 'codex';
  await ui.submit();
  assert.equal(ui.templates.size,2);
  assert.equal(ui.stored.size,0);
  ui.templates.get('flowline-developer').prompt = 'User instructions';
  await ui.submit();
  assert.equal(ui.templates.get('flowline-developer').prompt,'User instructions');
  assert.equal(ui.calls.filter(call => call.method === 'PUT').length,2);
});

test('starter saves an empty task draft and stable loop bindings without starting a run', async () => {
  const ui = editor();
  ui.run('developmentModal();');
  ui.element('#development-executor').value = 'codex';
  ui.element('#development-name').value = 'My workflow';
  ui.element('#development-limit').value = '3';
  await ui.submit();
  const saved = [...ui.stored.values()][0];
  assert.equal(saved.nodes[0].text,'');
  assert.equal(saved.nodes[3].type,'condition');
  assert.equal(saved.nodes[2].checkPolicy.decisionOutputId,saved.nodes[2].outputs[0].id);
  assert.equal(saved.edges.at(-1).loop,true);
  assert.equal(ui.run('saved.has(activeId)'),true);
  assert.equal(ui.calls.some(call => call.path === '/runs'),false);
});

test('failed pipeline save stays visible and retry reuses already saved role templates', async () => {
  const ui = editor();
  ui.run('developmentModal();');
  ui.element('#development-executor').value = 'codex';
  ui.element('#development-name').value = 'My workflow';
  ui.element('#development-limit').value = '3';
  ui.setFailure(true);
  await ui.submit();
  assert.equal(ui.element('#development-error').hidden,false);
  assert.match(ui.element('#development-error').textContent,/disk unavailable/);
  assert.equal(ui.run('pipelines.length'),0);
  assert.equal(ui.run('busy'),false);
  ui.setFailure(false);
  await ui.submit();
  assert.equal(ui.stored.size,1);
  assert.equal(ui.calls.filter(call => call.method === 'PUT' && call.path.startsWith('/templates/')).length,2);
});

test('loop settings preserve the draft until validation succeeds and cannot edit history', () => {
  const ui = editor(), p = pipeline();
  delete p.loop;
  ui.run(`pipelines = [${JSON.stringify(p)}]; activeId = pipelines[0].id; showLoopSettings();`);
  ui.element('#loop-start').value = p.nodes[1].id;
  ui.element('#loop-end').value = p.nodes[2].id;
  ui.element('#loop-verdict').value = p.nodes[2].outputs[0].id;
  ui.element('#loop-feedback').value = p.nodes[2].outputs[1].id;
  ui.element('#loop-limit').value = '0';
  ui.element('#loop-form').onsubmit({preventDefault(){}});
  assert.equal(ui.run('draft().loop'),undefined);
  assert.equal(ui.run('dirty.size'),0);
  ui.element('#loop-limit').value = '3';
  ui.element('#loop-form').onsubmit({preventDefault(){}});
  assert.equal(ui.run('draft().loop.maxIterations'),3);
  assert.equal(ui.run('dirty.has(activeId)'),true);
  ui.run('snapshotRun = {snapshot:clone(draft())};');
  const before = ui.element('#modal').innerHTML;
  ui.run('showLoopSettings();');
  assert.equal(ui.element('#modal').innerHTML,before);
});

test('condition nodes cannot become legacy OK/REWORK endpoints', () => {
  const p = pipeline();
  p.nodes.push({id:'condition',name:'Condition',type:'condition',outputs:[{id:'yes',name:'yes'},{id:'no',name:'no'}]});
  assert.doesNotMatch(loops.form(p,p.loop),/value="condition"/);
  p.loop.endNodeId = 'condition';
  assert.ok(loops.validate(p,p.loop).some(issue => issue.includes('AI или CMD')));
});

test('starter replaces missing profiles on copies of existing roles and leaves templates intact', async () => {
  const ui = editor();
  for (const role of development.templates('codex')) ui.templates.set(role.id,role);
  ui.templates.get('flowline-developer').prompt = 'Custom instructions';
  ui.run("executors = [{id:'chatgpt',kind:'chatgpt',name:'ChatGPT',available:true,agentAvailable:true}]; developmentModal();");
  const executor = ui.element('#development-executor');
  executor.value = 'chatgpt';
  executor.onchange();
  ui.element('#development-name').value = 'Restored roles';
  ui.element('#development-limit').value = '3';
  await ui.submit();
  assert.equal(ui.stored.size,0);
  assert.match(ui.element('#development-error').textContent,/Выберите модель ChatGPT/);
  const model = ui.element('#development-chatgpt-model');
  model.value = 'dev';
  model.onchange();
  await ui.submit();
  const roles = [...ui.stored.values()][0].nodes.filter(node => node.type === 'ai');
  assert.equal(roles[0].prompt,'Custom instructions');
  for (const role of roles) {
    assert.equal(role.executor,'chatgpt');
    assert.equal(role.chatgptMode,'agent');
    assert.equal(role.chatgptModel,'dev');
  }
  for (const template of ui.templates.values()) assert.equal(template.executor,'codex');
});

test('ChatGPT starter requires an explicit model and inserts both agent roles with the selected model', async () => {
  const ui = editor();
  ui.run("executors.push({id:'profile',kind:'chatgpt',name:'ChatGPT',available:true,agentAvailable:true}); developmentModal();");
  const executor = ui.element('#development-executor');
  executor.value = 'profile';
  executor.onchange();
  ui.element('#development-name').value = 'ChatGPT workflow';
  ui.element('#development-limit').value = '3';
  await ui.submit();
  assert.equal(ui.templates.size,0);
  assert.match(ui.element('#development-error').textContent,/Выберите модель ChatGPT/);
  const model = ui.element('#development-chatgpt-model');
  model.value = 'dev';
  model.onchange();
  await ui.submit();
  assert.equal(ui.templates.size,2);
  const pipeline = [...ui.stored.values()][0];
  assert.ok(pipeline);
  for (const role of [...ui.templates.values(),...pipeline.nodes.filter(node => node.type === 'ai')]) {
    assert.equal(role.executor,'profile');
    assert.equal(role.chatgptMode,'agent');
    assert.equal(role.chatgptModel,'dev');
  }
});
