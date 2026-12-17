const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

const decode = text => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => ({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[entity]));

// Deliberately bounded DOM fixture: parse actual rendered controls, reject unknown
// selectors, and dispatch property handlers. This does not model browser layout.
function inspector(type) {
  let elements = [];
  let focused;
  const matches = (element, selector) => {
    if (selector.startsWith('#')) return element.id === selector.slice(1);
    if (/^\[data-[\w-]+\]$/.test(selector)) return Object.hasOwn(element.attributes, selector.slice(1,-1));
    if (selector === '.panel-header h2') return element.tagName === 'h2';
    if (/^[a-z]+$/.test(selector)) return element.tagName === selector;
    if (selector === 'button:not(#close-inspector)') return element.tagName === 'button' && element.id !== 'close-inspector';
    throw new Error(`Unsupported fixture selector: ${selector}`);
  };
  const panel = {
    hidden:true,
    querySelectorAll(selector) { return elements.filter(element => selector.split(',').some(part => matches(element,part))); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    set innerHTML(html) {
      elements = [...html.matchAll(/<([a-z][\w-]*)\b([^>]*)>/g)].map(match => {
        const attributes = Object.fromEntries([...match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value]) => [name,decode(value || '')]));
        const content = html.slice(match.index + match[0].length).split(`</${match[1]}>`)[0];
        return {
          tagName:match[1], attributes, id:attributes.id,
          dataset:Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith('data-')).map(([name,value]) => [name.slice(5).replace(/-([a-z])/g,(_,letter) => letter.toUpperCase()),value])),
          value:match[1] === 'textarea' ? decode(content) : attributes.value || '',
          hidden:Object.hasOwn(attributes,'hidden'), disabled:Object.hasOwn(attributes,'disabled'), open:Object.hasOwn(attributes,'open'),
          selectionStart:0, selectionEnd:0,
          setAttribute(name,value) { this.attributes[name] = value; },
          setRangeText(text,start,end) { this.value = this.value.slice(0,start) + text + this.value.slice(end); this.selectionStart = this.selectionEnd = start + text.length; },
          dispatchEvent(event) { this[`on${event.type}`]?.({target:this}); },
          focus() { focused = this; }
        };
      });
    }
  };
  const document = {
    querySelector:selector => selector === '#inspector' ? panel : panel.querySelector(selector),
    querySelectorAll:selector => panel.querySelectorAll(selector),
    getElementById:id => panel.querySelector(`#${id}`)
  };
  const source = fs.readFileSync(`${__dirname}/app.js`,'utf8');
  const context = vm.createContext({FlowlineChatGPT:require('./chatgpt.js'),FlowlineGraph:require('./graph.js'),crypto,icon:() => '',document,Event});
  const run = code => vm.runInContext(code,context);
  run(source.slice(0,source.indexOf("\n$$('[data-icon]')")));
  // Keep the real inspector, form, dirty-state and graph logic; isolate unrelated
  // canvas/header rendering, which needs the rest of the application document.
  run(`renderHeader = () => {}; renderNodes = () => {};
    pipelines = [makePipeline()]; activeId = pipelines[0].id; ready = true;
    executors = [{id:'first',name:'First',available:true},{id:'second',name:'Second',available:true}];
    draft().nodes.push(makeNode(${JSON.stringify(type)},0,0)); selected = draft().nodes[0].id;
    renderInspector();`);
  return {run,panel,get:selector => document.querySelector(selector),focused:() => focused};
}

for (const type of ['ai','cmd']) {
  test(`${type} inspector wires edits only to rendered execution controls`, () => {
    const {run,get} = inspector(type);
    const edit = (selector,value,event = 'input') => {
      const field = get(selector);
      assert.ok(field,`${selector} exists`);
      assert.equal(typeof field[`on${event}`],'function',`${selector} has a handler`);
      field.value = value; field.dispatchEvent(new Event(event));
    };
    edit('#node-name','Edited');
    assert.equal(run('nodeById(selected).name'),'Edited');
    if (type === 'ai') {
      assert.equal(get('#node-command'),null);
      edit('#node-prompt','Use the supplied input');
      edit('#node-executor','second','change');
      assert.equal(run('nodeById(selected).prompt'),'Use the supplied input');
      assert.equal(run('nodeById(selected).executor'),'second');
    } else {
      assert.equal(get('#node-prompt'),null);
      assert.equal(get('#node-executor'),null);
      edit('#node-command','printf "%s" "{{literal}}"');
      assert.equal(run('nodeById(selected).command'),'printf "%s" "{{literal}}"');
    }
    edit('#node-input-json','{');
    assert.equal(run('nodeById(selected).inputJson'),'{');
    assert.equal(get('#node-input-json').attributes['aria-invalid'],'true');
    assert.equal(get('#json-error').hidden,false);
    edit('#node-input-json','{"value":1}');
    assert.equal(get('#node-input-json').attributes['aria-invalid'],'false');
    assert.equal(get('#json-error').hidden,true);
    assert.equal(run('dirty.has(activeId)'),true);
  });

  test(`${type} JSON token insertion dispatches input and updates the draft`, () => {
    const {run,get,panel,focused} = inspector(type);
    const field = get('#node-input-json');
    field.value = '{"branch":}'; field.selectionStart = field.selectionEnd = 10;
    const button = panel.querySelectorAll('[data-token]').find(element => element.dataset.target === 'node-input-json' && element.dataset.token === 'branch');
    assert.ok(button);
    button.dispatchEvent(new Event('click'));
    assert.equal(field.value,'{"branch":"{{branch}}"}');
    assert.equal(run('nodeById(selected).inputJson'),field.value);
    assert.equal(field.attributes['aria-invalid'],'false');
    assert.equal(focused(),field);
  });

  test(`${type} history renders without editable fields or mutation bindings`, () => {
    const {run,get,panel} = inspector(type);
    run('snapshotRun = {snapshot:clone(draft()),nodes:{}}; renderInspector();');
    assert.equal(panel.querySelectorAll('input,textarea,select').length,0);
    assert.equal(panel.querySelectorAll('button').length,1);
    assert.equal(get('#delete-node'),null);
    assert.equal(run('dirty.size'),0);
    get('#close-inspector').dispatchEvent(new Event('click'));
    assert.equal(panel.hidden,true);
    assert.equal(run('selected'),null);
    assert.equal(run('dirty.size'),0);
  });
}

test('AI prompt tokens dispatch input to the prompt only', () => {
  const {run,get,panel} = inspector('ai');
  const field = get('#node-prompt');
  field.value = 'Use '; field.selectionStart = field.selectionEnd = 4;
  const button = panel.querySelectorAll('[data-token]').find(element => element.dataset.target === 'node-prompt' && element.dataset.token === 'branch');
  button.dispatchEvent(new Event('click'));
  assert.equal(run('nodeById(selected).prompt'),'Use {{branch}}');
  assert.equal(run('nodeById(selected).inputJson'),'{}');
});

test('advanced inspector sections remain closed until needed and survive same-block rendering without changing data', () => {
  const {run,panel} = inspector('ai');
  const section = key => panel.querySelectorAll('[data-config-section]').find(element => element.dataset.configSection === key);
  run(`nodeById(selected).inputJson = '{ "exact":9007199254740993 }'; renderInspector();`);
  const before = run('JSON.stringify(draft())');
  assert.equal(section('inputs').open,false);
  assert.equal(section('outputs').open,false);
  section('inputs').open = true;
  section('aliases').open = true;
  run('renderInspector()');
  assert.equal(section('inputs').open,true);
  assert.equal(section('aliases').open,true);
  assert.equal(section('outputs').open,false);
  assert.equal(run('JSON.stringify(draft())'),before);
  assert.equal(run('dirty.size'),0);
  run(`draft().nodes.push(makeNode('ai',0,0)); selected = draft().nodes[1].id; renderInspector();`);
  assert.equal(section('inputs').open,false);
  assert.equal(section('aliases').open,false);
});

test('invalid JSON and removed output sources are revealed without silently replacing them', () => {
  const {run,panel,get} = inspector('cmd');
  const section = key => panel.querySelectorAll('[data-config-section]').find(element => element.dataset.configSection === key);
  run(`nodeById(selected).inputJson = '{broken'; nodeById(selected).outputs[0].source = 'custom-stream'; renderInspector();`);
  assert.equal(section('inputs').open,true);
  assert.equal(section('outputs').open,true);
  assert.equal(run('nodeById(selected).outputs[0].source'),'custom-stream');
  assert.equal(get('#node-input-json').value,'{broken');
  assert.equal(run('dirty.size'),0);
  section('inputs').open = false;
  get('#node-input-json').dispatchEvent(new Event('input'));
  assert.equal(section('inputs').open,true);
});

test('document choices contain only declarations from direct non-loop predecessors', () => {
  const {run} = inspector('ai');
  run(`draft().nodes.push(...['direct','ancestor','loop','other'].map(id => ({id,name:id,artifactOutputs:[{id:id+'-doc',name:'Spec',kind:'markdown'}]})));
    draft().edges = [{from:'direct',to:selected},{from:'direct',to:selected},{from:'ancestor',to:'direct'},{from:'loop',to:selected,loop:true}];`);
  assert.deepEqual(JSON.parse(run('JSON.stringify(artifactSourcesFor(nodeById(selected)))')),[{nodeId:'direct',nodeName:'direct',declarationId:'direct-doc',name:'Spec',kind:'markdown'}]);
});

test('invalid document draft blocks save and run before any API request', async () => {
  const {run} = inspector('ai');
  run(`FlowlineNodeArtifacts = {validationError:() => 'unfinished document JSON'}; api = () => { throw Error('unexpected API request'); };`);
  await assert.rejects(run('savePipeline()'),/исправьте JSON привязок документов/);
  await assert.rejects(run('startRun()'),/исправьте JSON привязок документов/);
});

test('editing after saving updates the saved replacement node and preserves open sections', async () => {
  const {run,panel,get} = inspector('ai');
  panel.querySelectorAll('[data-config-section]').find(section => section.dataset.configSection === 'inputs').open = true;
  run(`setBusy = value => {busy=value;}; renderSidebar=()=>{}; api=async(path,options)=>JSON.parse(options.body);`);
  await run('savePipeline(false)');
  assert.equal(panel.querySelectorAll('[data-config-section]').find(section => section.dataset.configSection === 'inputs').open,true);
  get('#node-prompt').value='Edited after save';
  get('#node-prompt').dispatchEvent(new Event('input'));
  assert.equal(run('nodeById(selected).prompt'),'Edited after save');
  assert.equal(run('dirty.has(activeId)'),true);
});

test('document picker ignores a stale block and forwards options through the action wrapper', async () => {
  const {run} = inspector('ai');
  run(`let releaseLibrary, picked = 0, bound = 0, optionsSeen, selectPin;
    getProjectLibrary = () => ({load:() => new Promise(resolve => {releaseLibrary=resolve;}),pickVersion:(callback,options)=>{picked++;selectPin=callback;optionsSeen=options;}});
    clearError = () => {}; showError = error => {throw error;};
    let picker = action((callback,options)=>pickNodeDocument(nodeById(selected),callback,options));
    let pending = picker(()=>bound++,{reservedNames:['spec']}); selected=null; releaseLibrary();`);
  await run('pending');
  assert.equal(run('picked'),0);
  run(`selected=draft().nodes[0].id; pending=picker(()=>bound++,{reservedNames:['spec']}); releaseLibrary();`);
  await run('pending');
  assert.equal(run('picked'),1);
  assert.equal(run('optionsSeen.reservedNames[0]'),'spec');
  run(`contextSelection.repositoryId='changed-project'`);
  assert.throws(()=>run(`selectPin({name:'document',versionId:'v1'})`),/Выбранный блок изменился/);
  assert.equal(run('bound'),0);
});

test('CMD stream selections update their matching stable output IDs', () => {
  const {run,panel} = inspector('cmd');
  const fields = panel.querySelectorAll('[data-output-source]');
  assert.equal(fields.length,3);
  for (const [index,field] of fields.entries()) {
    field.value = ['stderr','exitCode','stdout'][index];
    field.dispatchEvent(new Event('change'));
    assert.equal(run(`nodeById(selected).outputs.find(output => output.id === ${JSON.stringify(field.dataset.outputSource)}).source`),field.value);
  }
  assert.equal(run('dirty.has(activeId)'),true);
});

test('Text inspector edits literal text without JSON or execution controls', () => {
  const {run,get,panel} = inspector('text');
  for (const selector of ['#node-prompt','#node-executor','#node-command','#node-input-json','#add-input','#add-output']) assert.equal(get(selector),null,selector);
  assert.equal(panel.querySelectorAll('[data-output-name]').length,1);
  assert.equal(panel.querySelectorAll('[data-remove-output]').length,0);
  const field = get('#node-text');
  const literal = '  {{branch}}\n</textarea><script>example</script>\n';
  field.value = literal;
  field.dispatchEvent(new Event('input'));
  assert.equal(run('nodeById(selected).text'),literal);
  assert.equal(run('dirty.has(activeId)'),true);
  run('renderInspector();');
  assert.equal(get('#node-text').value,literal);
  assert(!run('Object.hasOwn(nodeById(selected),"inputJson")'));
});

test('disconnecting a prompt source restores the preserved local AI prompt', () => {
  const {run,get} = inspector('ai');
  run(`renderSidebar = () => {};
    nodeById(selected).prompt = 'Keep {{branch}} as local fallback';
    sourceNode = {...makeNode('text',0,0),id:'instructions',name:'Instructions'};
    draft().nodes.push(sourceNode);
    nodeById(selected).promptSource = {nodeId:sourceNode.id,outputId:sourceNode.outputs[0].id};
    draft().edges = [{from:sourceNode.id,to:selected}]; renderInspector();`);
  assert.equal(get('#node-prompt'),null);
  get('#disconnect-prompt').dispatchEvent(new Event('click'));
  assert.equal(run('draft().edges.length'),0);
  assert.equal(run('Object.hasOwn(nodeById(selected),"promptSource")'),false);
  assert.equal(get('#node-prompt').value,'Keep {{branch}} as local fallback');
  assert.equal(run('dirty.has(activeId)'),true);
});

test('Text historical inspector has no text editor or mutating controls', () => {
  const {run,get,panel} = inspector('text');
  run('snapshotRun = {snapshot:clone(draft()),nodes:{}}; renderInspector();');
  assert.equal(panel.querySelectorAll('input,textarea,select').length,0);
  assert.equal(get('#delete-node'),null);
  assert.equal(get('#node-text'),null);
  assert.equal(run('dirty.size'),0);
});

test('condition inspector validates boolean JSON, binds an upstream object and keeps outputs fixed', () => {
  const {run,get,panel} = inspector('condition');
  assert.equal(get('#node-executor'),null);
  assert.equal(get('#save-block-template'),null);
  assert.equal(panel.querySelectorAll('[data-output-name]').length,0);
  const field = get('#node-input-json');
  field.value = '{"result":"false"}'; field.dispatchEvent(new Event('input'));
  assert.equal(field.attributes['aria-invalid'],'true');
  field.value = '{"result":false}'; field.dispatchEvent(new Event('input'));
  assert.equal(field.attributes['aria-invalid'],'false');
  assert.equal(run('nodeById(selected).inputJson'),'{"result":false}');
  run(`draft().nodes.push({id:'source',name:'Source',type:'text',outputs:[{id:'output',name:'json'}]}); draft().edges.push({from:'source',to:selected}); renderInspector();`);
  const source = get('#condition-source');
  source.value = 'source.json'; source.dispatchEvent(new Event('change'));
  assert.equal(run('nodeById(selected).inputJson'),'{{source.json}}');
  assert.equal(get('#node-input-json').value,'{{source.json}}');
  get('#condition-source').value = ''; get('#condition-source').dispatchEvent(new Event('change'));
  assert.deepEqual(JSON.parse(run('nodeById(selected).inputJson')),{result:true});
});

test('condition repeat cap updates model and validates range; history has no editable controls', () => {
  const {run,get,panel} = inspector('condition');
  run(`renderEdges = () => {}; draft().edges.push({from:selected,to:'work',branch:'no',loop:true}); renderInspector();`);
  const field = get('#condition-limit');
  field.value = '0'; field.dispatchEvent(new Event('input'));
  assert.equal(field.attributes['aria-invalid'],'true');
  assert.equal(get('#condition-limit-error').hidden,false);
  field.value = '5'; field.dispatchEvent(new Event('input'));
  assert.equal(run('nodeById(selected).maxIterations'),5);
  assert.equal(get('#condition-limit-error').hidden,true);
  run('snapshotRun = {snapshot:clone(draft()),nodes:{}}; renderInspector();');
  assert.equal(panel.querySelectorAll('input,textarea,select').length,0);
  assert.equal(get('#delete-node'),null);
});

test('AI inspector chooses ChatGPT mode, model and removes them on switching to CLI', async () => {
  const {get,run} = inspector('ai');
  run(`executors.push({id:'sub',kind:'chatgpt',name:'Subscription',available:true,agentAvailable:true});
    api = async () => ({models:[{id:'selected',name:'Test model'}]}); renderInspector();`);
  assert.equal(get('#node-chatgpt-mode'),null);
  const select = (selector,value) => {
    const field = get(selector);
    field.value = value;
    field.dispatchEvent(new Event('change'));
  };
  select('#node-executor','sub');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run('nodeById(selected).chatgptMode'),'model');
  assert.match(get('#node-chatgpt-model').innerHTML,/Test model/);
  select('#node-chatgpt-mode','agent');
  select('#node-chatgpt-model','selected');
  assert.equal(run('nodeById(selected).chatgptModel'),'selected');
  assert.equal(run('nodeById(selected).chatgptMode'),'agent');
  select('#node-executor','first');
  assert.equal(get('#node-chatgpt-mode'),null);
  assert.equal(run('nodeById(selected).chatgptMode'),undefined);
  assert.equal(run('nodeById(selected).chatgptModel'),undefined);
});
