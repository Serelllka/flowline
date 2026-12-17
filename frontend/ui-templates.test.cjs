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
function harness() {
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
    element,api:async (url,options) => { const value=JSON.parse(options.body); saved.push(value); return value; },
    getExecutors:() => [{id:'codex',name:'Codex',available:true}],newID:kind => `${kind}-${++sequence}`,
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
