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
    querySelector(selector) {
      if (selector === '.panel-body') return {append() {}};
      return this.querySelectorAll(selector)[0] || null;
    },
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
          querySelector(selector) {
            if (!Object.hasOwn(this.dataset,'declaration')) throw Error('Expected a document row');
            const start = elements.indexOf(this) + 1;
            const next = elements.findIndex((e,i) => i >= start && Object.hasOwn(e.dataset,'declaration'));
            return elements.slice(start,next < 0 ? undefined : next).find(el=>matches(el,selector)) || null;
          },
          setAttribute(name,value) { this.attributes[name] = value; },
          setRangeText(text,start,end) { this.value = this.value.slice(0,start) + text + this.value.slice(end); this.selectionStart = this.selectionEnd = start + text.length; },
          dispatchEvent(event) { this[`on${event.type}`]?.({target:this}); },
          focus() { focused = this; }
        };
      });
    }
  };
  const document = {
    createElement:() => ({}),
    querySelector:selector => selector === '#inspector' ? panel : panel.querySelector(selector),
    querySelectorAll:selector => panel.querySelectorAll(selector),
    getElementById:id => panel.querySelector(`#${id}`)
  };
  const source = fs.readFileSync(`${__dirname}/app.js`,'utf8');
  const context = vm.createContext({FlowlineInspectorTabs:require('./inspector-tabs.js'),FlowlineChatGPT:require('./chatgpt.js'),FlowlineGraph:require('./graph.js'),FlowlineNodeArtifacts:require('./node-artifacts.js'),crypto,icon:() => '',document,Event});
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
  test(`${type} inspector closes cleanly before save, run and pipeline switch`, async () => {
    const {run,get,panel} = inspector(type);
    run(`const target = nodeById(selected), source = makeNode('text',0,0);
      draft().nodes.unshift(source);
      draft().edges.push({from:source.id,to:target.id});
      renderInspector();
      const ui = {'#repo-select':{value:'repo'},'#branch-select':{value:'main'},'#pr-select':{value:''}};
      const query = document.querySelector;
      document.querySelector = selector => query(selector) || ui[selector] || null;
      document.querySelectorAll = selector => query('#inspector').querySelectorAll(selector.replaceAll('#inspector ',''));
      for (const id of ['#add-repository','#empty-repository','#refresh-context','#run-drawer']) ui[id] = {};
      contextData.branches = [{name:'main'}]; repositories = [{id:'repo'}];
      renderSidebar = toast = schedulePoll = showRun = setView = restoreViewport = renderRepositorySelect = loadContext = () => {};
      const calls = [];
      api = async (url,options) => {
        calls.push(url);
        return options.method === 'PUT' ? JSON.parse(options.body) : {id:'run'};
      };`);
    assert.ok(get('#add-input'));
    get('#close-inspector').dispatchEvent(new Event('click'));
    assert.equal(panel.hidden,true);
    assert.equal(await run('savePipeline()'),true);
    await run('startRun()');
    assert.equal(run("calls.at(-1)"),'/runs');
    run(`selectNode(target.id);
      const other = clone(draft()); other.id = 'other'; pipelines.push(other); openPipeline(other.id);`);
    assert.equal(get('#add-input'),null);
    assert.equal(await run('savePipeline()'),true);
    assert.equal(run('calls.at(-1)'),'/pipelines/other');
  });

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

test('block name is edited once in the header and a single selected executor has a settings action', () => {
  const {run,get,panel}=inspector('ai');
  run('executors=executors.slice(0,1); renderInspector()');
  assert.equal(panel.querySelectorAll('#node-name').length,1);
  assert.equal(get('#node-name').attributes['aria-label'],'Название блока');
  assert.equal(get('#node-executor'),null);
  assert.equal(typeof get('#configure-executors').onclick,'function');
  assert.equal(run('dirty.size'),0);
  run("nodeById(selected).executor=''; renderInspector()");
  assert.ok(get('#node-executor'));
  run("nodeById(selected).executor='first'; executors[0].available=false; renderInspector()");
  assert.ok(get('#node-executor'));
  assert.ok(get('#configure-executors'));
});

test('advanced summary follows JSON edits, including errors and a return to the default', () => {
  const {panel,get,run}=inspector('ai');
  const section=key=>panel.querySelectorAll('[data-config-section]').find(el=>el.dataset.configSection===key);
  assert.equal(section('advanced').open,false);
  assert.equal(get('#input-alias'),null);
  assert.equal(get('#input-source'),null);
  assert.equal(get('#add-input'),null);
  const field=get('#node-input-json');
  field.value='{"n":9007199254740993}'; field.dispatchEvent(new Event('input'));
  assert.match(get('#summary-advanced').textContent,/JSON/);
  assert.equal(run('nodeById(selected).inputJson'),field.value);
  field.value='{'; field.dispatchEvent(new Event('input'));
  assert.equal(section('advanced').open,true);
  assert.match(get('#summary-advanced').textContent,/Проверьте/);
  field.value='{  }'; field.dispatchEvent(new Event('input'));
  assert.equal(get('#summary-advanced').textContent,'');
});

test('prompt uses one mention picker and shows automatic incoming data without requiring aliases', () => {
  const {run,get,panel} = inspector('ai');
  run(`const upstream={...makeNode('text',0,0),name:'Техническое задание'};
    draft().nodes.push(upstream); draft().edges.push({from:upstream.id,to:selected});
    let mentions;
    FlowlineMentions = {bind:(field,options)=>()=>{mentions=options;}};
    renderInspector();`);
  assert.ok(get('#mention-prompt'));
  assert.ok(!panel.querySelectorAll('[data-token]').some(button => button.dataset.target === 'node-prompt'));
  get('#mention-prompt').onclick();
  assert.equal(run('mentions.sources[0].nodeName'),'Техническое задание');
  assert.equal(run('mentions.sources[0].name'),'text');
  assert.equal(run('nodeById(selected).inputJson'),'{}');
  assert.equal(run('Object.keys(nodeById(selected).inputs).length'),0);
  assert.equal(run('dirty.size'),0);
});

test('pinned documents live in inputs and invalid edits open only the affected settings', () => {
  const {run,get,panel}=inspector('ai');
  const section=key=>panel.querySelectorAll('[data-config-section]').find(el=>el.dataset.configSection===key);
  assert.equal(get('#node-artifact-inputs'),null);
  assert.ok(get('#pick-artifact-input'));
  run(`nodeById(selected).artifactInputs=[{name:'spec',versionId:'v1'}];renderInspector()`);
  const raw=get('#node-artifact-inputs');
  raw.value='[{'; raw.dispatchEvent(new Event('input'));
  assert.equal(section('advanced').open,true);
  assert.match(get('#artifact-input-error').textContent,/JSON|Unexpected|Expected/);
  assert.equal(run('nodeById(selected).artifactInputs[0].versionId'),'v1');
  raw.value='[{"name":"spec","versionId":"v2"}]'; raw.dispatchEvent(new Event('input'));
  assert.equal(get('#node-artifact-inputs'),raw);
  assert.equal(run('nodeById(selected).artifactInputs[0].versionId'),'v2');
  const toggle=get('#check-policy-enabled');
  toggle.checked=true; toggle.dispatchEvent(new Event('change'));
  assert.equal(section('outputs').open,true);
  assert.equal(section('outputs').dataset.configError,'true');
});

test('a configured legacy checker keeps its verdict, feedback and retry limit visible', () => {
  const {run,get}=inspector('ai');
  run(`const review=nodeById(selected);
    review.outputs=[{id:'one',name:'grade'},{id:'two',name:'notes'}];
    draft().loop={startNodeId:'start',endNodeId:review.id,verdictOutputId:'one',feedbackOutputId:'two',maxIterations:5};
    draft().nodes.push({id:'start',type:'text',name:'Разработка'});
    renderInspector();`);
  assert.ok(get('#edit-check-loop'));
  assert.equal(get('#check-policy-enabled'),null);
  assert.match(run('renderNodeForm(review)'),/OK \/ REWORK[\s\S]*grade[\s\S]*notes[\s\S]*Разработка[\s\S]*5 попыток/);
  assert.equal(run('dirty.size'),0);
});

test('advanced inspector sections remain closed until needed and survive same-block rendering without changing data', () => {
  const {run,panel} = inspector('ai');
  const section = key => panel.querySelectorAll('[data-config-section]').find(element => element.dataset.configSection === key);
  run(`nodeById(selected).inputJson = '{ "exact":9007199254740993 }';
    const source=makeNode('text',0,0); draft().nodes.push(source);
    draft().edges.push({from:source.id,to:selected}); renderInspector();`);
  const before = run('JSON.stringify(draft())');
  assert.equal(section('advanced').open,false);
  assert.equal(section('outputs').open,false);
  section('advanced').open = true;
  section('aliases').open = true;
  run('renderInspector()');
  assert.equal(section('advanced').open,true);
  assert.equal(section('aliases').open,true);
  assert.equal(section('outputs').open,false);
  assert.equal(run('JSON.stringify(draft())'),before);
  assert.equal(run('dirty.size'),0);
  run(`draft().nodes.push(makeNode('ai',0,0)); selected = draft().nodes.at(-1).id; renderInspector();`);
  assert.equal(section('advanced').open,false);
  assert.equal(section('aliases'),undefined);
});

test('invalid JSON and removed output sources are revealed without silently replacing them', () => {
  const {run,panel,get} = inspector('cmd');
  const section = key => panel.querySelectorAll('[data-config-section]').find(element => element.dataset.configSection === key);
  run(`nodeById(selected).inputJson = '{broken'; nodeById(selected).outputs[0].source = 'custom-stream'; renderInspector();`);
  assert.equal(section('advanced').open,true);
  assert.equal(section('outputs').open,true);
  assert.equal(run('nodeById(selected).outputs[0].source'),'custom-stream');
  assert.equal(get('#node-input-json').value,'{broken');
  assert.equal(run('dirty.size'),0);
  section('advanced').open = false;
  get('#node-input-json').dispatchEvent(new Event('input'));
  assert.equal(section('advanced').open,true);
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
  panel.querySelectorAll('[data-config-section]').find(section => section.dataset.configSection === 'advanced').open = true;
  run(`setBusy = value => {busy=value;}; renderSidebar=()=>{}; api=async(path,options)=>JSON.parse(options.body);`);
  await run('savePipeline(false)');
  assert.equal(panel.querySelectorAll('[data-config-section]').find(section => section.dataset.configSection === 'advanced').open,true);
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

test('CMD result summary previews a rename without mutating graph links before confirmation', () => {
  const {run,get,panel}=inspector('cmd');
  const input=panel.querySelectorAll('[data-output-name]')[0];
  const before=run('JSON.stringify(draft())');
  input.value='report'; input.dispatchEvent(new Event('input'));
  assert.equal(get('#summary-advanced').textContent,'');
  assert.match(get('#summary-outputs').textContent,/stdout → report/);
  assert.equal(panel.querySelectorAll('[data-output-name]')[0],input);
  input.value='stdout'; input.dispatchEvent(new Event('input'));
  assert.equal(get('#summary-advanced').textContent,'');
  assert.equal(run('JSON.stringify(draft())'),before);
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
  assert.equal(run('nodeById(selected).inputJson'),'{"result":false}');
  assert.equal(get('#condition-value').value,'false');
});

test('a connection keeps the manual branch visible until an actual result is selected', () => {
  const {run,get} = inspector('condition');
  const summary = () => run("nodeSummary(nodeById(selected),'condition')");
  const hint = () => get('#condition-manual-hint');
  const change = (id,value) => {
    const field = get('#condition-'+id);
    field.value = value;
    field.dispatchEvent(new Event('change'));
  };
  assert.match(run('types.condition.summary'),/сравн.*результат.*yes.*no/i);
  assert.equal(summary(),'Всегда yes');
  assert.equal(hint().hidden,true);
  const original = run('nodeById(selected).inputJson');
  run(`draft().nodes.push({id:'qa',type:'ai',name:'Тестировщик',outputs:[{id:'d',name:'decision'}]});
    renderAll = renderInspector; connect('qa',selected); dirty.clear(); renderInspector();`);
  assert.equal(run('nodeById(selected).inputJson'),original);
  assert.equal(run('dirty.size'),0);
  assert.equal(hint().hidden,false);
  assert.match(hint().textContent,/всегда yes.*Что проверить/);
  change('value','false');
  assert.equal(summary(),'Всегда no');
  assert.match(hint().textContent,/всегда no/);
  change('source','qa.decision');
  assert.equal(summary(),'Тестировщик / decision · result = true');
  assert.equal(hint().hidden,true);
  change('source','');
  assert.equal(summary(),'Всегда no');
  assert.equal(hint().hidden,false);
  const json = get('#node-input-json');
  for (const [input,branch] of [['{"result":true,"extra":42}','yes'],['{"result":"{{qa.decision}}"}',''],['{"result":"false"}','']]) {
    json.value = input;
    json.dispatchEvent(new Event('input'));
    assert.equal(hint().hidden,!branch);
    assert.equal(summary().startsWith('Всегда '),!!branch);
    assert.equal(run('nodeById(selected).inputJson'),input);
  }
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

test('OAuth refresh adds ChatGPT to an open block without saving profiles or changing the draft',async () => {
  const {get,run,panel} = inspector('ai');
  run(`nodeById(selected).executor='codex'; executors=[]; renderInspector();
    settingsSession={infos:[],configs:[]};
    api=async path => {
      if (path === '/executors') return {configs:[],executors:[{id:'chatgpt',kind:'chatgpt',name:'ChatGPT',available:true,agentAvailable:true}]};
      if (path === '/chatgpt/models') return {models:[{id:'real-model',name:'Available model'}]};
      throw new Error('unexpected request '+path);
    };`);
  assert.ok(get('#configure-executors'));
  await run('refreshAvailableExecutors()');
  assert.equal(run('settingsSession.configs.length'),0);
  assert.equal(run('nodeById(selected).executor'),'codex');
  assert.equal(run('dirty.size'),0);
  assert.ok(panel.querySelectorAll('option').some(option => option.value === 'chatgpt'));
  const picker = get('#node-executor');
  picker.value = 'chatgpt';
  picker.dispatchEvent(new Event('change'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(get('#node-chatgpt-model').innerHTML,/Available model/);
  assert.equal(get('#node-chatgpt-model').disabled,false);
  assert.equal(get('#node-executor'),null);
  assert.ok(get('#configure-executors'));
  assert.equal(run('nodeById(selected).chatgptModel'),undefined);
  const mode = get('#node-chatgpt-mode'), model = get('#node-chatgpt-model');
  mode.value = 'agent'; mode.dispatchEvent(new Event('change'));
  model.value = 'real-model'; model.dispatchEvent(new Event('change'));
  run('renderInspector()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run('nodeById(selected).chatgptMode'),'agent');
  assert.equal(run('nodeById(selected).chatgptModel'),'real-model');
  assert.match(get('#node-chatgpt-model').innerHTML,/value="real-model" selected/);
  assert.equal(get('#node-chatgpt-model').disabled,false);
});

test('adding a removed Codex CLI profile restores the standard ID once', () => {
  const {run} = inspector('ai');
  run(`renderExecutorSettings = () => {};
    settingsSession={infos:[],configs:[],changed:new Set()};
    addProfile(settingsSession,'codex'); addProfile(settingsSession,'codex');`);
  assert.equal(run('settingsSession.configs[0].id'),'codex');
  assert.notEqual(run('settingsSession.configs[1].id'),'codex');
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

test('condition manual JSON survives switching blocks, sources and a refreshed draft without changing stored data', () => {
  const {run,get} = inspector('condition');
  run(`const first = selected, second = makeNode('condition',1,1);
    draft().nodes.push(second,{id:'src',name:'Check',type:'cmd',outputs:[{name:'stdout'}]});
    for (const to of [first,second.id]) draft().edges.push({from:'src',to});
    nodeById(first).inputJson=' { "result" : false }  ';
    renderInspector();`);
  assert.equal(run('dirty.size'),0);
  const change = (id,value) => {
    const field = get(id);
    field.value = value;
    field.dispatchEvent(new Event('change'));
  };
  change('#condition-value','true');
  assert.equal(get('#node-input-json').value,' { "result" : true }  ');
  change('#condition-source','src.stdout');
  run('selected = second.id; renderInspector()');
  const field = get('#node-input-json');
  field.value = '{"result":'; field.dispatchEvent(new Event('input'));
  assert.equal(get('#json-error').hidden,false);
  change('#condition-source','src.stdout');
  run('pipelines = clone(pipelines); selected = first; renderInspector()');
  change('#condition-source','');
  assert.equal(run('nodeById(selected).inputJson'),' { "result" : true }  ');
  run('selected = second.id; renderInspector()');
  change('#condition-source','');
  assert.equal(get('#node-input-json').value,'{"result":');
  assert.equal(get('#json-error').hidden,false);
});

test('condition JSON editing synchronizes the visible source without rewriting legacy values', () => {
  const {run,get} = inspector('condition');
  run(`draft().nodes.push({id:'src',name:'Check',type:'cmd',outputs:[{name:'stdout'}]});
    draft().edges.push({from:'src',to:selected}); renderInspector();`);
  const edit = text => {
    const field = get('#node-input-json');
    field.value = text;
    field.dispatchEvent(new Event('input'));
    assert.equal(run('nodeById(selected).inputJson'),text);
    assert.equal(get('#node-input-json'),field);
  };
  edit('"{{ src.stdout }}"');
  assert.equal(get('#condition-source').value,'src.stdout');
  edit('{{stdout}}');
  assert.equal(get('#condition-source').value,'src.stdout');
  assert.equal(get('#summary-condition-json').textContent,'Из блока');
  edit('{{removed.stdout}}');
  assert.equal(get('#summary-condition-json').textContent,'Источник недоступен');
  assert.equal(get('#node-input-json').value,'{{removed.stdout}}');
  edit('{"result":false}');
  assert.equal(get('#condition-source').value,'');
  assert.equal(get('#condition-value').value,'false');
  edit('{"result":"{{src.stdout}}","n":9007199254740993}');
  assert.equal(get('#json-error').hidden,true);
  assert.equal(get('#condition-value-field').hidden,true);
  edit('{"result":"true"}');
  assert.equal(get('#condition-value-field').hidden,true);
  assert.equal(get('#json-error').hidden,false);
});

test('standard CMD fields collapse independently of publication and custom names remain exposed',()=>{
  const {run,panel,get}=inspector('cmd');
  const section=key=>panel.querySelectorAll('[data-config-section]').find(el=>el.dataset.configSection===key);
  const original=run('JSON.stringify(draft())');
  const html=run('renderNodeForm(nodeById(selected))');
  assert.match(html,/Настроить выходы[\s\S]*data-output-source[\s\S]*<\/details>[\s\S]*id="add-artifact-output"/);
  assert.equal(section('cmd-streams').open,false);
  section('outputs').open=true;
  section('cmd-streams').open=true;
  run('renderInspector()');
  assert.equal(section('cmd-streams').open,true);
  section('cmd-streams').open=false;
  run('renderInspector()');
  assert.equal(section('outputs').open,true);
  assert.equal(section('cmd-streams').open,false);
  assert.equal(run('JSON.stringify(draft())'),original);
  assert.equal(run('dirty.size'),0);
  get('#add-artifact-output').onclick();
  assert.equal(run('nodeById(selected).artifactOutputs[0].outputId === nodeById(selected).outputs[0].id'),true);
  run("nodeById(selected).outputs[0].name='report'; renderInspector()");
  assert.equal(section('cmd-streams'),undefined);
  assert.equal(panel.querySelectorAll('[data-output-name]')[0].value,'report');
});

test('AI JSON output format is opt-in and survives redraw without changing output IDs',()=>{
  const {run,panel}=inspector('ai');
  const field=()=>panel.querySelectorAll('[data-output-format]')[0];
  const id=run('nodeById(selected).outputs[0].id');
  assert.equal(run('nodeById(selected).outputs[0].format'),undefined);
  field().value='json'; field().onchange();
  run('renderInspector()');
  assert.equal(run('nodeById(selected).outputs[0].format'),'json');
  assert.equal(run('nodeById(selected).outputs[0].id'),id);
  assert.match(run('renderNodeForm(nodeById(selected))'),/result · JSON/);
  field().value=''; field().onchange();
  assert.equal(run('Object.hasOwn(nodeById(selected).outputs[0],"format")'),false);
});

test('a new ChatGPT block chooses a real catalog entry once and does not replace explicit values',async()=>{
  const {run}=inspector('ai');
  run(`executors=[{id:'gone',available:false},{id:'chat',kind:'chatgpt',available:true}];
    const fresh=makeNode('ai',0,0), manual=makeNode('ai',0,0), orphan=makeNode('ai',0,0);
    draft().nodes.push(fresh,manual,orphan);
    let resolveCatalog, requests=0;
    api=()=>{requests++;return new Promise(resolve=>{resolveCatalog=resolve;});};
    for (const n of [fresh,manual,orphan]) chooseNewModel(draft(),n);
    manual.chatgptModel='manual-model';
    manual.chatgptMode='agent';
    orphan.executor='other';
    resolveCatalog({models:[{id:'available-model'}]});`);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('requests'),1);
  assert.equal(run('fresh.executor'),'chat');
  assert.equal(run('fresh.chatgptMode'),'model');
  assert.equal(run('fresh.chatgptModel'),'available-model');
  assert.equal(run('manual.chatgptModel'),'manual-model');
  assert.equal(run('manual.chatgptMode'),'agent');
  assert.equal(run('orphan.chatgptModel'),undefined);
});
