const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync,execFileSync} = require('node:child_process');
const pipeline = require('./pipeline.json');
const templates = require('./templates.json');
const templateAPI = require('../../frontend/templates.js');
const loops = require('../../frontend/loops.js');
const graph = require('../../frontend/graph.js');
const node = id => pipeline.nodes.find(item => item.id === id);

function execute(id, input, cwd = __dirname) {
  return spawnSync('/bin/bash',['--noprofile','--norc','-e','-o','pipefail','-c',node(id).command],
    {cwd,input:JSON.stringify(input),encoding:'utf8',timeout:20000});
}

function acceptedInput() {
  const check = JSON.stringify({passed:true,exitCode:0,command:'make test',stdout:'actual checks',stderr:''});
  return {
    data:{tests:check,staticChecks:check,reviewDecision:'{"result":true}',testerDecision:'{"result":true}',
      reviewFeedback:'Reviewed actual diff',testerFeedback:'All criteria verified',iteration:'2'},
    artifacts:{iteration_spec:{content:JSON.stringify({acceptanceCriteria:[{id:'C1'}],blockingQuestions:[]})},
      iteration_changes:{content:JSON.stringify({files:['example.txt'],remainingIssues:[],blockingQuestions:[]})},
      iteration_plan:{content:'Implementation plan'}}
  };
}

function repository(t) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'flowline-pipeline-example-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  execFileSync('git',['-c','init.defaultBranch=main','init','-q'],{cwd});
  execFileSync('git',['config','user.name','Flowline QA'],{cwd});
  execFileSync('git',['config','user.email','qa@example.invalid'],{cwd});
  execFileSync('git',['commit','--allow-empty','-qm','Initial fixture'],{cwd});
  return cwd;
}

test('example is a bounded graph with connected documents and portable role templates', () => {
  assert.equal(graph.hasCycle(pipeline.nodes,pipeline.edges),false);
  assert.deepEqual(loops.validate(pipeline,pipeline.loop),[]);
  assert.equal(pipeline.loop.maxIterations,3);
  for (const block of pipeline.nodes) {
    for (const binding of block.artifactInputs || []) {
      assert(pipeline.edges.some(edge=>edge.from===binding.nodeId && edge.to===block.id));
      assert(node(binding.nodeId).artifactOutputs.some(declaration=>declaration.id===binding.declarationId));
    }
    for (const source of Object.values(block.inputs)) {
      assert(pipeline.edges.some(edge=>edge.from===source.nodeId && edge.to===block.id));
      assert(node(source.nodeId).outputs.some(output=>output.id===source.outputId));
    }
  }
  for (const template of templates) {
    assert.deepEqual(templateAPI.validate(template),[]);
    let id=0;
    const instance=templateAPI.instantiate(template,kind=>`${kind}_${++id}`,0,0);
    assert(instance.artifactOutputs.every(declaration=>instance.outputs.some(output=>output.id===declaration.outputId)));
    if (instance.checkPolicy) assert(instance.outputs.some(output=>output.id===instance.checkPolicy.decisionOutputId));
  }
});

test('empty task stops before AI, while a concrete task is preserved', () => {
  const empty=execute('iteration_task_check',{data:{task:'  \n '}});
  assert.equal(empty.status,2);
  assert.match(empty.stderr,/Заполните текстовый блок/);
  const task='Add search without changing stored pipelines.';
  const actual=execute('iteration_task_check',{data:{task}});
  assert.equal(actual.status,0);
  assert.equal(actual.stdout,task);
});

test('gate approves only real positive reports and preserves the feedback artifact', () => {
  const input=acceptedInput();
  const actual=execute('iteration_gate',input);
  assert.equal(actual.status,0,actual.stderr);
  assert.equal(actual.stdout,'OK');
  const report=JSON.parse(actual.stderr);
  assert.equal(report.iteration,'2');
  assert.equal(report.verdict,'OK');
  assert.deepEqual(report.changes.files,['example.txt']);
  assert.equal(report.tests.stdout,'actual checks');
});

for (const key of ['tests','staticChecks']) {
  test(`failed ${key} forces REWORK despite two positive AI decisions`, () => {
    const input=acceptedInput();
    input.data[key]=JSON.stringify({passed:false,exitCode:2,command:'make check',stdout:'',stderr:'actual failure'});
    const actual=execute('iteration_gate',input);
    assert.equal(actual.status,0,actual.stderr);
    assert.equal(actual.stdout,'REWORK');
    assert.equal(JSON.parse(actual.stderr)[key].exitCode,2);
  });
}

for (const key of ['reviewDecision','testerDecision']) {
  test(`negative ${key} forces REWORK despite passing commands`, () => {
    const input=acceptedInput(); input.data[key]='{"result":false}';
    const actual=execute('iteration_gate',input);
    assert.equal(actual.status,0,actual.stderr);
    assert.equal(actual.stdout,'REWORK');
  });
}

test('blocking questions and unfinished developer work cannot be approved', () => {
  for (const field of ['blockingQuestions','remainingIssues']) {
    const input=acceptedInput();
    const changes=JSON.parse(input.artifacts.iteration_changes.content); changes[field]=['Still unresolved'];
    input.artifacts.iteration_changes.content=JSON.stringify(changes);
    assert.equal(execute('iteration_gate',input).stdout,'REWORK');
  }
});

test('malformed evidence fails the gate instead of manufacturing a verdict', () => {
  for (const amend of [
    input=>{input.data.tests='not JSON';},
    input=>{input.data.tests='{"passed":true,"exitCode":2,"command":"make test"}';},
    input=>{input.data.testerDecision='{"result":"false"}';},
    input=>{input.data.testerFeedback='';},
    input=>{input.artifacts.iteration_spec.content='{}';}
  ]) {
    const input=acceptedInput(); amend(input);
    const actual=execute('iteration_gate',input);
    assert.notEqual(actual.status,0);
    assert.equal(actual.stdout,'');
  }
});

test('test collector retains actual failing command status and streams', t => {
  const cwd=repository(t);
  fs.writeFileSync(path.join(cwd,'Makefile'),'test:\n\t@printf "actual stdout\\n"\n\t@printf "actual stderr\\n" >&2\n\t@exit 7\n');
  const actual=execute('iteration_tests',{data:{iteration:'1'}},cwd);
  assert.equal(actual.status,0,actual.stderr);
  const report=JSON.parse(actual.stdout);
  assert.equal(report.passed,false);
  assert.equal(report.exitCode,2); // make reports recipe failure as 2.
  assert.match(report.stdout,/actual stdout/);
  assert.match(report.stderr,/actual stderr/);
});

test('collectors run passing test/static commands and produce truthful reports', t => {
  const cwd=repository(t);
  fs.writeFileSync(path.join(cwd,'Makefile'),'test:\n\t@printf "tests passed\\n"\ncheck:\n\t@printf "static passed\\n"\n');
  for (const id of ['iteration_tests','iteration_static']) {
    const sha=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
    const actual=execute(id,{data:{iteration:'3'},context:{sha}},cwd);
    assert.equal(actual.status,0,actual.stderr);
    const report=JSON.parse(actual.stdout);
    assert.equal(report.passed,true);
    assert.equal(report.exitCode,0);
    assert.equal(report.iteration,'3');
  }
});

test('static check detects committed whitespace errors relative to the run base', t => {
  const cwd=repository(t);
  fs.writeFileSync(path.join(cwd,'Makefile'),'check:\n\t@printf "static passed\\n"\n');
  execFileSync('git',['add','.'],{cwd});
  execFileSync('git',['commit','-qm','Check fixture'],{cwd});
  const sha=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
  fs.writeFileSync(path.join(cwd,'changed.txt'),'added trailing spaces   \n');
  execFileSync('git',['add','.'],{cwd});
  execFileSync('git',['commit','-qm','Simulated developer commit'],{cwd});
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}),'');
  const actual=execute('iteration_static',{data:{iteration:'1'},context:{sha}},cwd);
  assert.equal(actual.status,0,actual.stderr);
  const report=JSON.parse(actual.stdout);
  assert.equal(report.passed,false);
  assert.notEqual(report.exitCode,0);
  assert.match(report.stdout+report.stderr,/trailing whitespace/);
  assert(report.command.includes(`${sha} HEAD --`));
  const invalid=execute('iteration_static',{data:{iteration:'1'},context:{sha:'not-a-sha'}},cwd);
  assert.notEqual(invalid.status,0);
  assert.equal(invalid.stdout,'');
});

test('Git summary reports actual changes from the fixed base commit', t => {
  const cwd=repository(t);
  fs.writeFileSync(path.join(cwd,'example.txt'),'before\n');
  execFileSync('git',['add','.'],{cwd});
  execFileSync('git',['commit','-qm','Initial'],{cwd});
  const base=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
  fs.writeFileSync(path.join(cwd,'example.txt'),'after\n');
  execFileSync('git',['add','.'],{cwd});
  execFileSync('git',['commit','-qm','Changed'],{cwd});
  const actual=execute('iteration_diff',{context:{sha:base}},cwd);
  assert.equal(actual.status,0,actual.stderr);
  const report=JSON.parse(actual.stdout);
  assert.equal(report.baseCommit,base);
  assert.notEqual(report.headCommit,base);
  assert.deepEqual(report.files,['M\texample.txt']);
  assert.equal(report.workingTreeStatus,'');
  const inventory=execute('iteration_inventory',{context:{sha:base,branch:'main'}},cwd);
  assert.equal(inventory.status,0,inventory.stderr);
  assert.deepEqual(JSON.parse(inventory.stdout).files,['example.txt']);
});
