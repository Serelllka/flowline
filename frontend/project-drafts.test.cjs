const test = require('node:test');
const assert = require('node:assert/strict');
const library = require('./project-library.js');

function fixture(put, saved = {revision:0, instructions:'', artifacts:[]}) {
  const fields = new Map(), writes = [];
  const field = name => {
    if (!fields.has(name)) fields.set(name,{value:'',dataset:{}});
    return fields.get(name);
  };
  const remove = {dataset:{pinRemove:'0'}};
  const element = {querySelector:field,querySelectorAll:selector => selector==='[data-pin-remove]' ? [remove] : []};
  const modal = {querySelector:field};
  const manager = library.create({
    element, getModal:()=>modal, openModal:html=>modal.innerHTML=html, closeModal(){}, modalHeader:()=>'', getRepositories:()=>[],
    api:async(path,options)=>{
      if (options?.method==='PUT') {
        const body = JSON.parse(options.body);
        writes.push({path,body});
        saved = put ? await put(body) : {...body,revision:body.expectedRevision+1};
        return saved;
      }
      if (path.endsWith('/project-context')) return path.includes('/two/') ? {revision:1,instructions:'second',artifacts:[]} : structuredClone(saved);
      if (path.endsWith('/versions')) return [{id:'old',version:3},{id:'latest',version:4}];
      return [{id:'doc',name:'Готовность UI',headVersionId:'latest'}];
    }
  });
  const type = value => {const input=field('#project-instructions'); input.value=value; input.oninput();};
  return {element,modal,field,manager,type,writes,remove};
}

test('repository drafts include instructions and pins, with version labels preserved across reloads',async()=>{
  const {manager,field,type,element,writes,remove} = fixture();
  await manager.load('one');
  type('draft');
  await field('[data-context-add]').onclick();
  await field('[data-pick-artifact]').onchange({target:{value:'doc'}});
  field('[data-pick-version]').value='old';
  await field('[data-pick-save]').onclick();
  assert.match(element.innerHTML,/Готовность UI<small>Версия 3/);
  assert.match(field('[data-context-status]').textContent,/не сохранены/i);
  await manager.load('two');
  assert.match(element.innerHTML,/second/);
  type('another draft');
  await manager.load('one');
  assert.match(element.innerHTML,/draft/);
  assert.match(element.innerHTML,/Готовность UI<small>Версия 3/);
  assert.equal(writes.length,0);
  assert.equal(await manager.saveContext(),true);
  assert.deepEqual(writes,[{path:'/repositories/one/project-context',body:{expectedRevision:0,instructions:'draft',artifacts:[{name:'UI',versionId:'old'}]}}]);
  assert.equal(manager.hasUnsavedChanges(),true);
  const reopened = fixture(null,{...writes[0].body,revision:1});
  await reopened.manager.load('one');
  assert.match(reopened.element.innerHTML,/Готовность UI<small>Версия 3/);
  assert.equal(reopened.manager.hasUnsavedChanges(),false);
  remove.onclick();
  await manager.load('one');
  assert.doesNotMatch(element.innerHTML,/Версия 3/);
  await manager.load('two');
  assert.match(element.innerHTML,/another draft/);
});

test('save protects newer edits during navigation and ignores repeated submits',async()=>{
  let finish;
  const {manager,type,writes,element} = fixture(body=>new Promise(resolve=>{finish=()=>resolve({...body,revision:1});}));
  await manager.load('one');
  type('first');
  const pending=manager.saveContext();
  type('newer');
  await manager.saveContext();
  assert.equal(writes.length,1);
  await manager.load('two');
  finish(); await pending;
  assert.match(element.innerHTML,/second/);
  await manager.load('one');
  assert.match(element.innerHTML,/newer/);
  assert.equal(manager.hasUnsavedChanges(),true);
  const retry=manager.saveContext();
  assert.equal(writes[1].body.expectedRevision,1);
  finish();await retry;
  assert.equal(manager.hasUnsavedChanges(),false);
});

test('failed save preserves draft and creation fields have labels',async()=>{
  const {manager,type,element,modal,field}=fixture(async()=>{throw Error('conflict');});
  await manager.load('one');
  type('unsaved');
  assert.equal(await manager.saveContext(),false);
  await manager.load('one');
  assert.match(element.innerHTML,/unsaved/);
  assert.equal(manager.hasUnsavedChanges(),true);
  field('[data-artifact-new]').onclick();
  for (const name of ['name','kind','content']) {
    assert.match(modal.innerHTML,new RegExp('for="artifact-'+name+'"'));
    assert.match(modal.innerHTML,new RegExp('id="artifact-'+name+'"'));
  }
});
