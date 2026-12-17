const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const development = require('./development.js');
const blocks = require('./templates.js');
const graph = require('./graph.js');

function ids() {
  let sequence = 0;
  return kind => `${kind}_${++sequence}`;
}
function options() {
  const [developer,tester] = development.templates('codex');
  return {name:'Разработка с проверкой',task:'Добавить поиск по пайплайнам.',developer,tester};
}

test('role templates carry explicit task, feedback and verdict contracts without automatic remote actions', () => {
  const [developer,tester] = development.templates('codex');
  assert.equal(developer.id,'flowline-developer');
  assert.equal(tester.id,'flowline-tester');
  assert.equal(developer.name,'Разработчик');
  assert.equal(tester.name,'Тестировщик');
  for (const template of [developer,tester]) {
    assert.equal(template.type,'ai');
    assert.equal(template.executor,'codex');
    assert.deepEqual(blocks.validate(template),[]);
    assert.match(template.prompt,/AGENTS\.md/);
    assert.match(template.prompt,/Не выполняй push, создание или изменение PR, merge, релиз/);
  }
  assert.deepEqual(JSON.parse(developer.inputJson),{task:'{{task}}',feedback:'{{loop_feedback}}',iteration:'{{loop_iteration}}'});
  assert.deepEqual(JSON.parse(tester.inputJson),{task:'{{task}}',changes:'{{changes}}',iteration:'{{loop_iteration}}'});
  assert.deepEqual(developer.outputs,[{key:'changes',name:'changes'}]);
  assert.deepEqual(tester.outputs,[{key:'decision',name:'decision'},{key:'feedback',name:'feedback'}]);
  assert.match(tester.prompt,/Не исправляй код/);
  assert.match(developer.prompt,/не придумывай задачу и не меняй код/);
  assert.throws(() => development.templates(' '),/исполнителя/);
});

test('starter graph connects task to both roles and configures stable feedback output IDs', () => {
  const input = options();
  input.task = '  Literal {{branch}} task\n';
  const result = development.pipeline(input,ids());
  const [task,developer,tester,condition] = result.nodes;
  assert.equal(task.type,'text');
  assert.equal(task.text,input.task);
  assert.equal(task.outputs[0].name,'task');
  assert.deepEqual(result.edges,[{from:task.id,to:developer.id},{from:task.id,to:tester.id},{from:developer.id,to:tester.id},{from:tester.id,to:condition.id},{from:condition.id,to:developer.id,branch:'no',loop:true}]);
  assert.equal(graph.hasCycle(result.nodes,result.edges.filter(edge=>!edge.loop)),false);
  assert.equal(result.loop,undefined);
  assert.equal(condition.inputJson,`{{${tester.id}.decision}}`);
  assert.equal(condition.maxIterations,3);
  assert.deepEqual(tester.checkPolicy,{decisionOutputId:tester.outputs[0].id,feedbackOutputId:tester.outputs[1].id});
  assert.deepEqual(result.viewport,{x:0,y:0,zoom:1});
  assert.deepEqual(result.nodes.map(node => [node.x,node.y]),[[40,100],[360,360],[700,100],[1020,100]]);
  assert.equal(result.edges.some(edge => edge.to === task.id),false);
  assert.deepEqual(graph.availableSources(result,tester).map(output => output.name),['task','changes']);
  assert.deepEqual(graph.availableSources(result,developer).map(output => output.name),['task']);
  const stableID = tester.checkPolicy.decisionOutputId;
  tester.outputs[0].name = 'renamed_verdict';
  assert.equal(tester.checkPolicy.decisionOutputId,stableID);
});

test('created pipelines and role templates are independent snapshots with fresh identities', () => {
  const input = options(), original = structuredClone(input), newID = ids();
  input.developer.prompt = 'Custom developer instructions';
  input.developer.inputs = {old:{nodeId:'old',outputId:'old-output'}};
  input.developer.promptSource = {nodeId:'old',outputId:'old-output'};
  const first = development.pipeline(input,newID), firstSnapshot = structuredClone(first);
  const second = development.pipeline(input,newID);
  assert.equal(first.nodes[1].prompt,'Custom developer instructions');
  assert.deepEqual(first.nodes[1].inputs,{});
  assert.equal(first.nodes[1].promptSource,undefined);
  const identities = [first,second].flatMap(p => [p.id,...p.nodes.flatMap(node => [node.id,...node.outputs.map(output => output.id)])]);
  assert.equal(new Set(identities).size,identities.length);
  input.developer.prompt = 'Later template edit';
  input.tester.outputs[0].name = 'edited';
  second.nodes[1].outputs[0].name = 'edited instance';
  assert.deepEqual(first,firstSnapshot);
  assert.deepEqual(development.templates('codex'),[original.developer,original.tester]);
});

test('starter rejects incomplete or incompatible edited templates and invalid iteration limits', () => {
  for (const mutate of [
    input => { input.developer.outputs = [{name:'renamed_changes'}]; },
    input => { input.tester.outputs = [{name:'verdict'}]; },
    input => { input.tester.outputs = [{name:'feedback'}]; },
    input => { input.developer.type = 'cmd'; },
    input => { input.tester.executor = ''; },
    input => { input.developer.prompt = ''; },
    input => { input.tester.inputJson = '[]'; }
  ]) {
    const input = options();
    mutate(input);
    assert.throws(() => development.pipeline(input,ids()),/Разработчик|Тестировщик/);
  }
  for (const maxIterations of [0,11,1.5,NaN,'3']) assert.throws(() => development.pipeline({...options(),maxIterations},ids()),/попыток/);
  for (const maxIterations of [1,10]) assert.equal(development.pipeline({...options(),maxIterations},ids()).nodes[3].maxIterations,maxIterations);
  for (const task of ['', ' ']) assert.equal(development.pipeline({...options(),task},ids()).nodes[0].text,task);
  assert.throws(() => development.pipeline({...options(),task:null},ids()),/Задача должна быть текстом/);
  assert.throws(() => development.pipeline({...options(),name:''},ids()),/название/);
});

test('browser module exposes the same pure builder through the existing template helpers', () => {
  const context = vm.createContext({FlowlineTemplates:blocks});
  vm.runInContext(fs.readFileSync(`${__dirname}/development.js`,'utf8'),context);
  assert.equal(typeof context.FlowlineDevelopment.templates,'function');
  assert.equal(typeof context.FlowlineDevelopment.pipeline,'function');
  const [developer,tester] = context.FlowlineDevelopment.templates('claude');
  const result = context.FlowlineDevelopment.pipeline({name:'Browser',task:'Real task',developer,tester},ids());
  assert.equal(result.nodes[1].executor,'claude');
  assert.equal(result.nodes[3].maxIterations,3);
});
