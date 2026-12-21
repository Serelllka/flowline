const test = require('node:test');
const assert = require('node:assert/strict');
const templates = require('./templates.js');

const definition = overrides => ({
  id:'review',name:'Тестировщик',type:'ai',executor:'codex',prompt:'Проверь изменения.',command:'',
  inputJson:'{ "large":9007199254740993, "task":"{{changes}}" }',
  outputs:[{key:'decision-key',name:'decision'},{key:'feedback-key',name:'feedback'}],
  artifactOutputs:[{key:'report-key',name:'Отчёт',kind:'markdown',outputKey:'feedback-key'}],
  checkPolicy:{decisionOutputKey:'decision-key',feedbackOutputKey:'feedback-key'},...overrides
});

// Event harness for disclosure state and controller payloads; browser rendering is checked separately.
function harness(executors=[{id:'codex',name:'Codex',available:true}]) {
  const controls = new Map(), saved = [];
  let html = '', sequence = 0;
  const element = {
    get innerHTML() { return html; },
    set innerHTML(value) { html=value; controls.clear(); },
    classList:{add() {}},
    querySelector(selector) {
      if (selector.startsWith('#') && !html.includes(`id="${selector.slice(1)}"`)) return null;
      if (!controls.has(selector)) controls.set(selector,{value:'',disabled:false,hidden:true,textContent:'',open:false,dataset:{},focus() {}});
      return controls.get(selector);
    },
    querySelectorAll(selector) {
      const attribute = selector.match(/^\[(data-[\w-]+)\]$/)?.[1];
      if (attribute) return [...html.matchAll(new RegExp(`${attribute}="([^"]*)"`,'g'))].map(([,value]) => {
        const field = this.querySelector(`[${attribute}="${value}"]`);
        const key = attribute.slice(5).replace(/-([a-z])/g,(_,letter) => letter.toUpperCase());
        field.dataset[key] = value;
        return field;
      });
      return selector === 'input,textarea,select,button' ? [...controls.values()] : [];
    }
  };
  const controller = templates.create({
    element,api:async (url,options) => { if(url==="/chatgpt/models")return {models:[{id:"gpt-test"}]}; const value=JSON.parse(options.body); saved.push(value); return value; },
    getExecutors:() => executors,newID:kind => `${kind}-${++sequence}`,
    openModal() {},closeModal() { controller.dismiss(); },modalHeader:() => '',getModal:() => element,onUse() {},icon:() => ''
  });
  const section = name => element.querySelectorAll('[data-config-section]').find(item => item.dataset.configSection===`template-${name}`);
  const input = (selector,value) => { const field=element.querySelector(selector); field.value=value; field.oninput(); };
  return {controller,element,saved,section,input};
}

test('template editor keeps task fields primary and all configured sections closed by default', () => {
  const {controller,element,section}=harness();
  controller.edit(definition());
  assert.deepEqual(element.querySelectorAll('[data-config-section]').map(item => item.dataset.configSection),[
    'template-inputs','template-outputs','template-documents','template-check'
  ]);
  for (const name of ['inputs','outputs','documents','check']) assert.equal(section(name).open,false,name);
  const primary=element.innerHTML.replace(/<details\b[\s\S]*?<\/details>/g,'');
  for (const id of ['name','type','executor','prompt']) assert.match(primary,new RegExp(`id="template-${id}"`));
  assert.match(primary,/Инструкции/);
  assert.doesNotMatch(primary,/template-(?:json|artifacts|check)|data-template-output|decision-key|report-key/);
  assert.match(element.innerHTML,/JSON настроен/);
  assert.match(element.innerHTML,/Проверка результата[\s\S]*?Настроена/);
});

test('opening, collapsing and saving advanced template sections preserves exact configuration and keys', async () => {
  const {controller,section,saved}=harness(), source=definition(), original=structuredClone(source);
  controller.edit(source);
  for (const name of ['inputs','outputs','documents','check']) { section(name).open=true; section(name).open=false; }
  await controller.save();
  assert.deepEqual(saved,[templates.payload(original)]);
  assert.deepEqual(source,original);
  assert.equal(saved[0].inputJson,original.inputJson);
  assert.deepEqual(saved[0].artifactOutputs,original.artifactOutputs);
  assert.deepEqual(saved[0].checkPolicy,original.checkPolicy);
});

test('opening and saving a legacy template does not manufacture output keys', async () => {
  const {controller,saved}=harness();
  const source=definition({outputs:[{name:'result'}],artifactOutputs:undefined,checkPolicy:undefined});
  controller.edit(source);
  await controller.save();
  assert.deepEqual(saved[0].outputs,[{name:'result'}]);
  assert.deepEqual(source.outputs,[{name:'result'}]);
});

test('template section expansion survives rerender and resets for another template', () => {
  const {controller,element,section}=harness();
  controller.edit(definition());
  section('outputs').open=true;
  section('documents').open=true;
  element.querySelector('#template-add-output').onclick();
  assert.equal(section('outputs').open,true);
  assert.equal(section('documents').open,true);
  assert.equal(section('inputs').open,false);
  assert.equal(section('check').open,false);
  controller.edit(definition({id:'another'}));
  for (const name of ['inputs','outputs','documents','check']) assert.equal(section(name).open,false,name);
});

test('a blank instruction with a selected CLI and an added document points to the exact field in the action area',async()=>{
  const {controller,element,saved,input}=harness();
  controller.edit();
  input('#template-name','Разработчик');
  input('#template-prompt','');
  element.querySelector('#template-add-document').onclick();
  await controller.save();
  assert.equal(saved.length,0);
  const alert=element.querySelector('#template-error');
  assert.equal(alert.hidden,false);
  assert.match(alert.textContent,/«Инструкции»/);
  assert.doesNotMatch(alert.textContent,/исполнител|промпт/i);
  assert.match(element.innerHTML,/<form id="template-form"[^>]*novalidate/);
  assert.match(element.innerHTML,/class="template-fields"[\s\S]*<div class="modal-actions">\s*<p[^>]*id="template-error"[^>]*role="alert"[\s\S]*id="template-save"/);
  assert.match(element.innerHTML,/data-doc-name="0"[^>]*><\/label>\s*<button[^>]*data-doc-remove="0"[^>]*aria-label="Удалить документ Документ"/);
  input('#template-prompt','Новые инструкции');
  await controller.save();
  assert.equal(saved[0].prompt,'Новые инструкции');
  assert.equal(saved[0].artifactOutputs.length,1);
});

test('missing executor and missing instructions are separate template errors',()=>{
  const noExecutor=templates.validate(definition({executor:''}));
  assert.equal(noExecutor.length,1);
  assert.match(noExecutor[0],/исполнител/i);
  assert.doesNotMatch(noExecutor[0],/промпт|инструкции/i);
  assert.equal(templates.validate(definition({executor:'',prompt:' '})).length,2);
});

test('invalid advanced values expose their section and visible errors without saving', async () => {
  for (const [name,overrides] of [
    ['inputs',{inputJson:'{invalid'}],
    ['outputs',{outputs:[{key:'decision-key',name:'bad name'},{key:'feedback-key',name:'feedback'}]}],
    ['documents',{artifactOutputs:[{key:'report',name:'Report',kind:'markdown',outputKey:'missing'}]}],
    ['check',{checkPolicy:{decisionOutputKey:'missing',feedbackOutputKey:'feedback-key'}}]
  ]) {
    const {controller,element,section,saved}=harness();
    controller.edit(definition(overrides));
    await controller.save();
    assert.equal(section(name).open,true,name);
    assert.equal(element.querySelector('#template-advanced').open,true,name);
    assert.equal(element.querySelector('#template-error').hidden,false,name);
    assert.ok(element.querySelector('#template-error').textContent.length,name);
    assert.equal(saved.length,0,name);
  }
});

test('invalid document JSON remains editable after rerender and cannot save an older valid value', async () => {
  const {controller,element,section,input,saved}=harness();
  controller.edit(definition());
  input('#template-artifacts','[{"unfinished":');
  element.querySelector('#template-add-output').onclick();
  assert.match(element.innerHTML,/id="template-artifacts"[^>]*>\[\{&quot;unfinished&quot;:/);
  await controller.save();
  assert.equal(section('documents').open,true);
  assert.match(element.querySelector('#template-error').textContent,/JSON-массивом/);
  assert.equal(saved.length,0);
});

test('removing a preceding legacy output keeps remaining document references stable', async () => {
  const {controller,element,saved}=harness();
  controller.edit(definition({
    outputs:[{name:'unused'},{name:'report'}],checkPolicy:undefined,
    artifactOutputs:[{key:'document',name:'Report',kind:'markdown',outputKey:'output_2'}]
  }));
  element.querySelectorAll('[data-template-remove]')[0].onclick();
  await controller.save();
  assert.deepEqual(saved[0].outputs,[{key:'output_2',name:'report'}]);
  assert.equal(saved[0].artifactOutputs[0].outputKey,'output_2');
});

test('CMD and Text keep script or text primary while their output configuration stays collapsed', () => {
  for (const type of ['cmd','text']) {
    const source=templates.fresh(type,`${type}-template`);
    const original=structuredClone(source);
    const html=templates.form(source,[]);
    const primary=html.replace(/<details\b[\s\S]*?<\/details>/g,'');
    assert.match(primary,new RegExp(`id="template-${type==='cmd'?'command':'text'}"`));
    assert.doesNotMatch(primary,/data-template-output|template-json/);
    assert.doesNotMatch(html,/<details[^>]*\sopen(?:\s|=|>)/);
    assert.deepEqual(source,original);
  }
});

test('AI, CMD and Text keep separate unsaved drafts, including invalid raw document input',async()=>{
  const {controller,element,saved,input,section}=harness();
  const change=type=>element.querySelector('#template-type').onchange({target:{value:type}});
  const source=definition();
  controller.edit(source);
  input('#template-prompt','Updated instructions');
  section('outputs').open=true;
  input('#template-artifacts','[{"draft":');
  change('cmd');
  assert.match(element.innerHTML,/id="template-json"[^>]*>\{\}<\/textarea>/);
  input('#template-command','printf task');
  input('#template-json','{"only":"cmd"}');
  input('[data-template-output="0"]','report');
  change('text');
  input('#template-text','only text');
  change('cmd');
  assert.match(element.innerHTML,/printf task/);
  assert.match(element.innerHTML,/only&quot;:&quot;cmd/);
  assert.match(element.innerHTML,/value="report"/);
  change('ai');
  assert.equal(section('outputs').open,true);
  assert.match(element.innerHTML,/Updated instructions/);
  assert.match(element.innerHTML,/\[{&quot;draft&quot;:/);
  await controller.save();
  assert.equal(saved.length,0);
  input('#template-artifacts',JSON.stringify(source.artifactOutputs));
  await controller.save();
  assert.deepEqual(saved,[templates.payload({...source,prompt:'Updated instructions'})]);
});

test('capturing instructions copies only the linked text and keeps graph references intact',async()=>{
  const {controller,element,saved}=harness();
  const source={id:'src',name:'Source <A>',type:'text',text:'  Real {{task}}\n',outputs:[{id:'out',name:'text'}]};
  const node={...templates.fresh('ai','ai','codex'),name:'Developer',prompt:'Stale fallback',promptSource:{nodeId:'src',outputId:'out'}};
  const graph={nodes:[source,node],edges:[{from:'src',to:'ai'}]},before=structuredClone(graph);
  controller.capture(node,graph);
  assert.match(element.innerHTML,/Source &lt;A&gt;/);
  assert.match(element.innerHTML,/Real \{\{task\}\}/);
  assert.doesNotMatch(element.innerHTML,/Stale fallback/);
  await controller.save();
  assert.equal(saved[0].prompt,source.text);
  assert.equal(saved[0].promptSource,undefined);
  assert.deepEqual(graph,before);
  controller.capture(node,{nodes:[{...source,outputs:[]}],edges:graph.edges});
  assert.doesNotMatch(element.innerHTML,/Stale fallback/);
  await controller.save();
  assert.equal(saved.length,1);
});

test('single available executor remains explicit when unchosen or unavailable, and ChatGPT mode/model survive type changes',async()=>{
  const profile={id:'chat',name:'ChatGPT',kind:'chatgpt',available:true,agentAvailable:true};
  const {controller,element,saved}=harness([profile]);
  const source=definition({executor:'chat'});
  controller.edit(source);
  await Promise.resolve();
  assert.doesNotMatch(element.innerHTML,/<select[^>]*id="template-executor"/);
  assert.match(element.innerHTML,/template-executor-name/);
  const change=(name,value)=>{const field=element.querySelector('#template-'+name); field.value=value;field.onchange({target:field});};
  change('chatgpt-mode','agent');
  change('chatgpt-model','gpt-test');
  change('type','cmd');
  change('type','ai');
  await controller.save();
  assert.deepEqual(saved,[templates.payload({...source,chatgptMode:'agent',chatgptModel:'gpt-test'})]);
  for(const [id,profiles] of [['',[profile]],['chat',[{...profile,available:false}]],['chat',[profile,{...profile,id:'second'}]]]) {
    assert.match(templates.form({...source,executor:id},profiles),/<select[^>]*id="template-executor"/);
  }
});

test('named document controls update raw JSON and keep keys when changing source or switching types',async()=>{
  const {controller,element,saved,input}=harness();
  const source=definition();
  controller.edit(source);
  input('[data-doc-name="0"]','Release');
  input('[data-doc-kind="0"]','json');
  const raw=()=>JSON.parse(element.querySelector('#template-artifacts').value);
  assert.deepEqual(raw()[0],{...source.artifactOutputs[0],name:'Release',kind:'json'});
  const origin=element.querySelector('[data-doc-source="0"]');
  origin.value='';origin.onchange();
  input('[data-doc-path="0"]','out/doc.json');
  const expected={name:'Release',key:'report-key',kind:'json',path:'out/doc.json'};
  assert.deepEqual(raw(),[expected]);
  element.querySelector('#template-add-document').onclick();
  assert.match(element.innerHTML,/data-doc-name="1"/);
  element.querySelector('[data-doc-remove="1"]').onclick();
  element.querySelector('#template-type').onchange({target:{value:'text'}});
  element.querySelector('#template-type').onchange({target:{value:'ai'}});
  assert.match(element.innerHTML,/value="out\/doc.json"/);
  await controller.save();
  assert.deepEqual(saved[0].artifactOutputs,[expected]);
});

test('advanced summary updates on input and malformed raw documents cannot overwrite saved values',async()=>{
  const {controller,element,saved,input}=harness();
  controller.edit({...templates.fresh('ai','t','codex'),name:'A'});
  const summary=element.querySelector('#template-advanced-summary');
  input('#template-json','{"custom":true}');
  assert.match(summary.textContent,/JSON/);
  input('#template-json','{}');
  assert.equal(summary.textContent,'');
  input('#template-artifacts','[null]');
  assert.match(summary.textContent,/Ошибка · Документы/);
  await controller.save();
  assert.equal(saved.length,0);
  assert.equal(element.querySelector('#template-advanced').open,true);
  assert.equal(element.querySelector('#template-raw').open,true);
  input('#template-artifacts','[{"key":"d","name":"Doc","kind":"text","outputKey":"output_1"}]');
  assert.match(element.querySelector('#template-document-fields').innerHTML,/value="Doc"/);
  await controller.save();
  assert.equal(saved[0].artifactOutputs[0].name,'Doc');
});
