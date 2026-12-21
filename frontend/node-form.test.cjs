const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

// Load the declarations without browser event wiring; render the real forms.
function app() {
  const source = fs.readFileSync(`${__dirname}/app.js`, 'utf8');
  const context = vm.createContext({FlowlineGraph:require('./graph.js'), FlowlineLoops:require('./loops.js'), crypto, icon:() => ''});
  vm.runInContext(source.slice(0,source.indexOf("\n$$('[data-icon]')")),context);
  vm.runInContext("pipelines = [makePipeline()]; activeId = pipelines[0].id;",context);
  return code => vm.runInContext(code,context);
}

test('palette has AI, CMD, condition and Text types with execution-specific defaults', () => {
  const run = app();
  assert.equal(run('Object.keys(types).join()'), 'ai,cmd,condition,text');
  assert.equal(run("makeNode('develop',0,0).type"), 'ai');
  assert.equal(run("makeNode('review',0,0).inputJson"), '{}');
  assert.equal(run("makeNode('cmd',0,0).executor"), '');
  assert.equal(run("makeNode('cmd',0,0).command"), 'input=$(cat)\nprintf \'%s\\n\' "$input"');
  const text = run("makeNode('text',30,40)");
  assert.equal(text.type,'text');
  assert.equal(text.text,'');
  assert.equal(text.x,30);
  assert.equal(text.y,40);
  assert.equal(text.outputs.length,1);
  assert.equal(text.outputs[0].name,'text');
  assert.ok(text.outputs[0].id);
  for (const key of ['executor','prompt','command','inputJson','promptSource']) assert(!Object.hasOwn(text,key),key);
});
test('Text body contains literal text and one output without repeating the header name', () => {
  const run = app();
  const html = run(`renderNodeForm({...makeNode('text',0,0),text:${JSON.stringify('  {{literal}} </textarea><script>example</script>\n')}})`);
  assert.match(html,/id="node-text"/);
  assert.doesNotMatch(html,/id="node-name"/);
  assert.equal((html.match(/data-output-name=/g) || []).length,1);
  assert.match(html,/\{\{literal\}\} &lt;\/textarea&gt;&lt;script&gt;example&lt;\/script&gt;/);
  assert.doesNotMatch(html,/id="(?:node-executor|node-prompt|node-command|node-input-json|add-input|add-output)"|data-remove-output=|<script>/);
});
test('bound AI prompt displays its stable source and follows output renaming', () => {
  const run = app();
  run(`sourceNode = {...makeNode('text',0,0),id:'source',name:'Instructions <script>',text:'Use <code> & {{literal}}'};
    aiNode = {...makeNode('ai',300,0),id:'ai',prompt:'Local fallback',promptSource:{nodeId:'source',outputId:sourceNode.outputs[0].id}};
    draft().nodes = [sourceNode,aiNode]; draft().edges = [{from:'source',to:'ai'}];`);
  let html = run('renderNodeForm(aiNode)');
  assert.match(html,/id="disconnect-prompt"/);
  assert.match(html,/Instructions &lt;script&gt;/);
  assert.match(html,/Показать инструкции[\s\S]*Use &lt;code&gt; &amp; \{\{literal\}\}/);
  assert.doesNotMatch(html,/id="node-prompt"|<script>|Local fallback/);
  run("sourceNode.outputs[0].name = 'instructions';");
  html = run('renderPromptField(aiNode,[])');
  assert.match(html,/instructions/);
  assert.equal(run('aiNode.promptSource.outputId === sourceNode.outputs[0].id'),true);
  assert.equal(run('aiNode.prompt'),'Local fallback');
  run("sourceNode.outputs = [];");
  const missing = run('renderPromptField(aiNode,[])');
  assert.match(missing,/недоступен/);
  assert.doesNotMatch(missing,/Показать инструкции|Local fallback/);
});
test('AI and CMD inspectors expose only their relevant execution fields', () => {
  const run = app();
  const cmd = run("renderNodeForm(makeNode('cmd',0,0))");
  assert.match(cmd,/id="node-command"/);
  assert.match(cmd,/id="node-input-json"/);
  assert.match(cmd,/data-output-source=/);
  assert.match(cmd,/Результаты[\s\S]*stdout, stderr, exitCode[\s\S]*Дополнительно/);
  assert.match(cmd,/stdin/);
  assert.doesNotMatch(cmd,/id="node-executor"|id="node-prompt"/);
  const ai = run("renderNodeForm(makeNode('ai',0,0))");
  assert.match(ai,/id="node-executor"/);
  assert.match(ai,/id="node-prompt"/);
  assert.doesNotMatch(ai,/id="node-command"|data-output-source=/);
});

test('suggested tokens identify a source just once, keep aliases and restrict loop data to its body', () => {
  const run = app();
  run(`const text={...makeNode('text',0,0),id:'task',name:'Описание задачи'};
    const ai={...makeNode('ai',0,0),id:'dev',prompt:'{{text}} {{task.text}}'};
    const end={...makeNode('condition',0,0),id:'check'};
    const outside={...makeNode('ai',0,0),id:'out'};
    draft().nodes=[text,ai,end,outside]; draft().edges=[{from:text.id,to:ai.id},{from:ai.id,to:end.id},{from:end.id,to:outside.id}];`);
  const before=run('JSON.stringify(draft())');
  const html=run('renderNodeForm(ai)');
  assert.match(html,/data-token="task.text"/);
  assert.doesNotMatch(html,/data-token="(?:text|loop_iteration|loop_feedback)"/);
  assert.equal(run('JSON.stringify(draft())'),before);
  run("draft().edges.push({from:'check',to:'dev',loop:true,branch:'no'})");
  assert.match(run('renderNodeForm(ai)'),/data-token="loop_feedback"/);
  assert.doesNotMatch(run('renderNodeForm(outside)'),/data-token="loop_iteration"/);
  run("ai.inputs={taskText:{nodeId:text.id,outputId:text.outputs[0].id}}; draft().edges=[];");
  const missing=run('renderNodeForm(ai)');
  assert.match(missing,/data-remove-input="taskText"/);
  assert.doesNotMatch(missing,/id="input-alias"/);
  assert.match(missing,/data-config-section="advanced" open data-config-error/);
});
test('legacy form rendering preserves absence of JSON field; history escapes code and has no editable fields', () => {
  const run = app();
  run("legacy = {id:'old',type:'develop',prompt:'old',outputs:[]}; renderNodeForm(legacy)");
  assert.equal(run("Object.hasOwn(legacy,'inputJson')"),false);
  const history = run("renderResult({id:'cmd',type:'cmd',command:'<script>alert(1)</script>',outputs:[]},{status:'error',exitCode:7,inputJson:{data:{value:'<img>'}},stdout:'result',stderr:'failure'})");
  assert.match(history,/&lt;script&gt;/);
  assert.match(history,/&lt;img&gt;/);
  assert.match(history,/stdout/);
  assert.match(history,/stderr/);
  assert.match(history,/7/);
  assert.doesNotMatch(history,/<input|<textarea|<select|<script>/);
});

test('actual JSON history preserves numeric tokens across browser JSON parsing', () => {
  const run = app();
  const raw = '{"data":{"large":9007199254740993,"exponent":1e400,"html":"<img>"}}';
  const response = `{"inputJson":${raw},"inputJsonText":${JSON.stringify(raw)}}`;
  run(`result = JSON.parse(${JSON.stringify(response)})`);
  const history = run("renderResult({id:'cmd',type:'cmd',outputs:[]},result)");
  assert.match(history,/9007199254740993/);
  assert.match(history,/1e400/);
  assert.match(history,/&lt;img&gt;/);
  assert.doesNotMatch(history,/9007199254740992|<img>/);
});
test('Text history displays literal snapshot text and output without editable execution fields', () => {
  const run = app();
  const html = run(`renderResult({type:'text',text:'{{literal}} <img>'},{status:'success',outputs:{text:'{{literal}} <img>'}})`);
  assert.match(html,/\{\{literal\}\} &lt;img&gt;/);
  assert.doesNotMatch(html,/<input|<textarea|<select|<img>|Исполнитель|Исходный JSON/);
});

test('condition has fixed yes/no defaults and a strict JSON form without AI controls', () => {
  const run = app();
  const node = run("makeNode('condition',12,34)");
  assert.equal(node.type,'condition');
  assert.deepEqual(JSON.parse(node.inputJson),{result:true});
  assert.equal(node.outputs.map(output => output.name).join(','),'yes,no');
  assert.equal(new Set(node.outputs.map(output => output.id)).size,2);
  assert.equal(node.maxIterations,3);
  const html = run("renderNodeForm(makeNode('condition',12,34))");
  assert.match(html,/id="condition-source"/);
  assert.match(html,/id="node-input-json"/);
  assert.match(html,/yes/);
  assert.match(html,/no/);
  assert.doesNotMatch(html,/id="(?:node-executor|node-command|node-prompt|add-output|condition-limit)"|data-output-name|data-remove-output/);
});

test('condition form exposes cycle cap only for an actual repeat and escapes source labels', () => {
  const run = app();
  run(`condition = {...makeNode('condition',0,0),id:'condition'};
    sourceNode = {...makeNode('text',0,0),id:'source',name:'<script>source</script>'};
    draft().nodes = [sourceNode,condition];
    draft().edges = [{from:'source',to:'condition'},{from:'condition',to:'source',branch:'no',loop:true}];
    condition.inputJson = '{{source.text}}';`);
  const html = run('renderNodeForm(condition)');
  assert.match(html,/id="condition-limit"/);
  assert.match(html,/value="source.text" selected/);
  assert.match(html,/&lt;script&gt;source/);
  assert.doesNotMatch(html,/<script>/);
  const history = run(`renderResult(condition,{status:'success',branch:'yes',inputJson:{result:true},outputs:{yes:'true',no:'false'}})`);
  assert.match(history,/Выбран выход <strong>yes/);
  assert.doesNotMatch(history,/<input|<textarea|<select|Исполнитель/);
});
