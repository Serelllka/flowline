const test=require('node:test');
const assert=require('node:assert/strict');
const library=require('./project-library.js');
const continuation=require('./run-continuation.js');

function surface(){
  const nodes=new Map();
  return {innerHTML:'',querySelector(selector){
    if(!nodes.has(selector))nodes.set(selector,{value:'',checked:false,hidden:false,disabled:false,textContent:'',innerHTML:''});
    return nodes.get(selector);
  },querySelectorAll(){return [];}};
}
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {resolve,promise};};
const event={preventDefault(){}};
const run={id:'run-private-id',checkpointId:'checkpoint-private-id',pipelineName:'Разработка',createdAt:'2026-11-25T10:00:00Z',context:{repository:{id:'repo'}},snapshot:{nodes:[{id:'ai',name:'Разработчик',type:'ai',prompt:'Literal {{value}}',inputJson:'{"integer":9007199254740993}'}]}};
function continuationFixture(api){
  const modal=surface();
  const controller=continuation.create({api,openModal:html=>{modal.innerHTML=html;},closeModal(){},modalHeader:title=>`<h2>${title}</h2>`,getModal:()=>modal,newID:()=> 'request',onCreated(){}});
  return {modal,controller,field:name=>modal.querySelector(`[data-${name}]`)};
}
function libraryFixture(api){
  const element=surface(),modal=surface();
  const controller=library.create({element,api,getRepositories:()=>[{id:'repo',name:'Проект'},{id:'other',name:'Другой'}],openModal:html=>{modal.innerHTML=html;},closeModal(){},modalHeader:title=>`<h2>${title}</h2>`,getModal:()=>modal});
  return {element,modal,controller,field:name=>modal.querySelector(`[data-${name}]`)};
}
const context={id:'revision',revision:1,instructions:'saved',artifacts:[{name:'spec',versionId:'private-version'}]};
const artifacts=[{id:'doc',name:'Specification',kind:'markdown'},{id:'doc2',name:'Other',kind:'text'}];

test('version labels show version and date without internal IDs; generated aliases avoid reserved names',()=>{
  const label=library.versionLabel({version:3,id:'private-version',createdAt:'2026-11-25T10:00:00Z'});
  assert.match(label,/Версия 3/);assert.match(label,/2026/);assert.doesNotMatch(label,/private-version/);
  assert.equal(library.suggestedAlias('Specification',['Specification','Specification_2']),'Specification_3');
  assert.equal(library.suggestedAlias('context'),'context_2');
  assert.equal(library.suggestedAlias('Документ'),'document');
  assert.equal(library.suggestedAlias('123 notes'),'document_123_notes');
});

test('library pin retains its alias and unavailable version metadata stays collapsed',async()=>{
  const calls=[];
  const fixture=libraryFixture(async path=>{calls.push(path);return path.endsWith('project-context')?structuredClone(context):artifacts;});
  await fixture.controller.load('repo');
  assert.match(fixture.element.innerHTML,/spec<small>версия закреплена/);
  assert.match(fixture.element.innerHTML,/<details class="config-section"><summary>Метаданные<\/summary><code>private-version/);
  assert.equal(calls.length,2,'no content or version fetches while rendering pins');
});

test('picker starts with document then version and returns an unchanged unique alias with only binding fields',async()=>{
  const fixture=libraryFixture(async path=>path.endsWith('project-context')?structuredClone(context):path.endsWith('/versions')?[{id:'v3',version:3,createdAt:'2026-11-25T10:00:00Z'}]:artifacts);
  await fixture.controller.load('repo');let selected;
  await fixture.controller.pickVersion(pin=>{selected=pin;},{reservedNames:['Specification']});
  assert.ok(fixture.modal.innerHTML.indexOf('data-pick-artifact')<fixture.modal.innerHTML.indexOf('data-pin-name'));
  assert.match(fixture.modal.innerHTML,/<details class="config-section" data-pin-advanced>/);
  await fixture.field('pick-artifact').onchange({target:{value:'doc'}});
  assert.equal(fixture.field('pin-name').value,'Specification_2');
  fixture.field('pin-name').value='custom_alias';
  await fixture.field('pick-artifact').onchange({target:{value:'doc2'}});
  assert.equal(fixture.field('pin-name').value,'custom_alias');
  fixture.field('pick-version').value='v3';
  await fixture.field('pick-save').onclick();
  assert.deepEqual(selected,{name:'custom_alias',versionId:'v3'});
});

test('choosing a document preserves unsaved project instructions and rejects a pin from the old project',async()=>{
  const fixture=libraryFixture(async path=>path.endsWith('project-context')?structuredClone(context):path.endsWith('/versions')?[{id:'v3',version:3}]:artifacts);
  await fixture.controller.load('repo');
  fixture.element.querySelector('#project-instructions').value='unsaved instructions';
  await fixture.element.querySelector('[data-context-add]').onclick();
  await fixture.field('pick-artifact').onchange({target:{value:'doc'}});
  fixture.field('pick-version').value='v3';await fixture.field('pick-save').onclick();
  assert.match(fixture.element.innerHTML,/unsaved instructions/);
  assert.match(fixture.element.innerHTML,/Specification<small>/);
  await fixture.element.querySelector('[data-context-add]').onclick();
  const oldSave=fixture.field('pick-save').onclick;
  await fixture.controller.load('other');
  await oldSave();
  assert.doesNotMatch(fixture.element.innerHTML,/Specification<small>/);
});

test('saving project context cannot replace the selected project after switching',async()=>{
  const pending=deferred();
  const fixture=libraryFixture(async(path,options)=>options?.method==='PUT'?pending.promise:path.endsWith('project-context')?{...structuredClone(context),instructions:path.includes('other')?'other instructions':'saved'}:[]);
  await fixture.controller.load('repo');fixture.element.querySelector('#project-instructions').value='changed';
  const saving=fixture.element.querySelector('[data-context-form]').onsubmit(event);
  await fixture.controller.load('other');pending.resolve({...context,instructions:'old saved response'});await saving;
  assert.match(fixture.element.innerHTML,/other instructions/);assert.doesNotMatch(fixture.element.innerHTML,/old saved response/);
});

test('continuation keeps metadata collapsed, hides unchecked editors and preserves exact input text',async()=>{
  const calls=[];const fixture=continuationFixture(async(path,options)=>{calls.push(JSON.parse(options.body));return {hash:'preview',errors:[]};});
  await fixture.controller.open(run,'ai',{});
  assert.match(fixture.modal.innerHTML,/<p>Разработка ·/);
  assert.match(fixture.modal.innerHTML,/<details class="config-section"><summary>Метаданные запуска<\/summary><p>Исходный запуск: run-private-id/);
  assert.equal(fixture.field('editor-prompt').hidden,true);assert.equal(fixture.field('editor-input').hidden,true);
  await fixture.field('continuation-form').onsubmit(event);assert.deepEqual(calls[0].overrides,{nodes:{}});
  fixture.field('override-input').checked=true;fixture.field('override-input').onchange();
  assert.equal(fixture.field('editor-input').hidden,false);
  fixture.field('continuation-input').value=run.snapshot.nodes[0].inputJson;
  await fixture.field('continuation-form').onsubmit(event);
  assert.equal(calls[1].overrides.nodes.ai.inputJson,'{"integer":9007199254740993}');
  fixture.field('override-input').checked=false;fixture.field('override-input').onchange();
  assert.equal(fixture.field('editor-input').hidden,true);
  assert.equal(fixture.field('continuation-input').value,'{"integer":9007199254740993}');
  await fixture.field('continuation-form').onsubmit(event);assert.deepEqual(calls[2].overrides,{nodes:{}});
});

test('current project context loads only explicitly and returning to saved ignores a late response',async()=>{
  const calls=[],pending=deferred();
  const fixture=continuationFixture(async(path,options)=>{calls.push({path,body:options?.body&&JSON.parse(options.body)});return path.endsWith('project-context')?pending.promise:{hash:'preview',errors:[]};});
  await fixture.controller.open(run,'ai',{});assert.equal(calls.length,0);
  const loading=fixture.field('context-choice').onchange({target:{value:'current'}});
  assert.equal(calls[0].path,'/repositories/repo/project-context');
  await fixture.field('continuation-form').onsubmit(event);assert.equal(calls.length,1,'preview blocked until context resolves');
  await fixture.field('context-choice').onchange({target:{value:'saved'}});
  pending.resolve({id:'current-context',revision:5});await loading;
  assert.equal(fixture.field('continuation-context').value,'');
  await fixture.field('continuation-form').onsubmit(event);assert.deepEqual(calls[1].body.overrides,{nodes:{}});
});

test('selected current context pins the fetched revision without rewriting other override fields',async()=>{
  const calls=[];const fixture=continuationFixture(async(path,options)=>{calls.push({path,body:options?.body&&JSON.parse(options.body)});return path.endsWith('project-context')?{id:'current-context',revision:5}:{hash:'preview',errors:[]};});
  await fixture.controller.open(run,'ai',{});
  fixture.field('continuation-prompt').value='Edited {{instructions}}';fixture.field('override-prompt').checked=true;
  await fixture.field('context-choice').onchange({target:{value:'current'}});
  await fixture.field('continuation-form').onsubmit(event);
  assert.deepEqual(calls[1].body.overrides,{nodes:{ai:{prompt:'Edited {{instructions}}'}},projectContextRevisionId:'current-context'});
  assert.match(fixture.field('context-status').textContent,/Версия 5/);
});

test('failed repeat preview disables creation and does not reuse a previously valid preview',async()=>{
  let previews=0,created=0;
  const fixture=continuationFixture(async path=>{
    if(path.endsWith('/continue')){created++;return {id:'child'};}
    if(++previews===1)return {hash:'preview',errors:[]};
    throw Error('preview unavailable');
  });
  await fixture.controller.open(run,'ai',{});
  await fixture.field('continuation-form').onsubmit(event);assert.equal(fixture.field('continuation-create').disabled,false);
  await fixture.field('continuation-form').onsubmit(event);assert.equal(fixture.field('continuation-create').disabled,true);
  await fixture.field('continuation-create').onclick();assert.equal(created,0);
  assert.match(fixture.field('continuation-error').textContent,/preview unavailable/);
});

test('manual context revision entered during loading is preserved over the late response',async()=>{
  const pending=deferred(),calls=[];
  const fixture=continuationFixture(async(path,options)=>{
    if(path.endsWith('project-context'))return pending.promise;
    calls.push(JSON.parse(options.body));return {hash:'preview',errors:[]};
  });
  await fixture.controller.open(run,'ai',{});
  const loading=fixture.field('context-choice').onchange({target:{value:'current'}});
  await fixture.field('context-choice').onchange({target:{value:'manual'}});
  fixture.field('continuation-context').value='manual-revision';
  fixture.field('continuation-form').oninput();
  pending.resolve({id:'late-revision',revision:7});await loading;
  await fixture.field('continuation-form').onsubmit(event);
  assert.equal(calls[0].overrides.projectContextRevisionId,'manual-revision');
});

test('a rejected context change names the exact snapshot block and never promises reuse',async()=>{
  const cmd={...run,snapshot:{nodes:[
    {id:'sp',name:'Другой блок',type:'text'},
    {id:'spec',name:'Описание <задачи>',type:'text'},
    {id:'cmd',name:'Проверка',type:'cmd'}
  ]}};
  let created=0;
  const {controller,field}=continuationFixture(async path=>{
    if(path.endsWith('/project-context'))return {id:'latest',revision:6};
    if(path.endsWith('/continue'))created++;
    return {rerunNodeIds:['cmd'],reusedNodeIds:['spec'],errors:[
      'Изменение общего контекста требует пересчитать блок spec',
      'Изменение общего контекста требует пересчитать блок spec-other',
      'Иная ошибка <server>'
    ]};
  });
  await controller.open(cmd,'cmd',{});
  await field('context-choice').onchange({target:{value:'current'}});
  await field('continuation-form').onsubmit(event);
  const html=field('continuation-preview').innerHTML;
  assert.match(html,/Описание &lt;задачи&gt;/);
  assert.match(html,/с блока «Проверка».*Сохранённая версия/);
  assert.doesNotMatch(html,/Использовать результаты|Другой блок|блок spec<|<server>/);
  assert.match(html,/Изменение общего контекста требует пересчитать блок spec-other/);
  assert.match(html,/Иная ошибка &lt;server&gt;/);
  assert.equal(field('continuation-create').disabled,true);
  await field('continuation-create').onclick();
  assert.equal(created,0);
});

test('CMD preview and creation use only the selected context source and preserve exact edits',async()=>{
  const calls=[];
  const {controller,modal,field}=continuationFixture(async(path,options)=>{
    if(path.endsWith('/project-context'))return {id:'latest',revision:6};
    calls.push(JSON.parse(options.body));
    return {hash:'ok',errors:[],rerunNodeIds:['cmd'],reusedNodeIds:['before']};
  });
  const cmd={...run,snapshot:{nodes:[{id:'before',name:'Подготовка',type:'text'},{id:'cmd',name:'Итог',type:'cmd'}]}};
  await controller.open(cmd,'cmd',{});
  assert.doesNotMatch(modal.innerHTML,/Другая версия контекста/);
  assert.match(modal.innerHTML,/value="manual"/);
  const choice=value=>field('context-choice').onchange({target:{value}});
  const preview=()=>field('continuation-form').onsubmit(event);
  const manual=field('continuation-context');
  assert.equal(manual.disabled,true);
  assert.equal(field('manual-context').hidden,true);
  const input='{"number":9007199254740993,"raw":1e400}';
  field('override-input').checked=true;
  field('continuation-input').value=input;
  await choice('manual');
  assert.equal(manual.disabled,false);
  assert.equal(field('manual-context').hidden,false);
  manual.value='   ';
  await preview();
  assert.equal(calls.length,0);
  assert.match(field('continuation-error').textContent,/ID версии/);
  manual.value=' manual-id ';
  await preview();
  assert.equal(calls[0].overrides.projectContextRevisionId,'manual-id');
  await choice('current');
  assert.equal(field('continuation-create').disabled,true);
  assert.equal(manual.disabled,true);
  assert.equal(field('manual-context').hidden,true);
  manual.value='stale';
  await preview();
  assert.equal(calls[1].overrides.projectContextRevisionId,'latest');
  await choice('saved');
  manual.value='stale';
  await field('continuation-create').onclick();
  assert.equal(calls.length,2);
  await preview();
  assert.match(field('continuation-preview').innerHTML,/Итог.*Подготовка/);
  await field('continuation-create').onclick();
  for(const payload of calls.slice(2))assert.deepEqual(payload.overrides,{nodes:{cmd:{inputJson:input}}});
  assert.equal(calls[3].previewHash,'ok');
});

function historyFixture(api){
  const element=surface(),cards=artifacts.map(artifact=>({dataset:{artifact:artifact.id}}));let modal,closed=0;
  element.querySelectorAll=selector=>selector==='[data-artifact]'?cards:[];
  const controller=library.create({element,api,getRepositories:()=>[{id:'repo',name:'Проект'},{id:'other',name:'Другой'}],openModal(html){
    modal=surface();modal.innerHTML=html;const buttons=new Map();
    modal.querySelectorAll=selector=>{
      if(selector!=='[data-version]')return [];
      return [...modal.querySelector('[data-version-list]').innerHTML.matchAll(/data-version="([^"]+)"/g)].map(([,id])=>{
        if(!buttons.has(id))buttons.set(id,{dataset:{version:id}});
        return buttons.get(id);
      });
    };
  },closeModal(){closed++;},modalHeader:title=>`<h2>${title}</h2>`,getModal:()=>modal || surface()});
  return {controller,cards,element,get closed(){return closed;},get modal(){return modal;}};
}
const historyVersion=(id,content)=>({id,version:1,createdAt:'2026-11-25T10:00:00Z',content,sha256:'hash',byteLength:10,origin:{}});

test('artifact history ignores out-of-order content responses from earlier version selections',async()=>{
  const first=deferred(),second=deferred();
  const fixture=historyFixture(async path=>{
    if(path.endsWith('project-context'))return structuredClone(context);
    if(path.endsWith('/versions'))return [{id:'v1',version:1},{id:'v2',version:2}];
    if(path.endsWith('/v1'))return first.promise;
    if(path.endsWith('/v2'))return second.promise;
    return artifacts;
  });
  await fixture.controller.load('repo');await fixture.cards[0].onclick();
  const buttons=fixture.modal.querySelectorAll('[data-version]');
  const older=buttons[0].onclick(),newer=buttons[1].onclick();
  second.resolve(historyVersion('v2','new version'));await newer;
  first.resolve(historyVersion('v1','old version'));await older;
  const html=fixture.modal.querySelector('[data-version-detail]').innerHTML;
  assert.match(html,/new version/);assert.doesNotMatch(html,/old version/);
});

test('artifact history list and content cannot replace a subsequently opened document dialog',async()=>{
  const oldList=deferred(),oldContent=deferred();let delayList=true;
  const fixture=historyFixture(async path=>{
    if(path.endsWith('project-context'))return structuredClone(context);
    if(path==='/artifacts/doc/versions' && delayList)return oldList.promise;
    if(path.endsWith('/versions'))return [{id:'v1',version:1}];
    if(path.endsWith('/v1'))return oldContent.promise;
    return artifacts;
  });
  await fixture.controller.load('repo');
  const pendingList=fixture.cards[0].onclick();await fixture.cards[1].onclick();
  const secondDialog=fixture.modal;
  oldList.resolve([{id:'old-list-version',version:8}]);await pendingList;
  assert.equal(fixture.modal,secondDialog);assert.doesNotMatch(secondDialog.querySelector('[data-version-list]').innerHTML,/old-list-version/);
  delayList=false;await fixture.cards[0].onclick();
  const pendingContent=fixture.modal.querySelectorAll('[data-version]')[0].onclick();
  await fixture.cards[1].onclick();const current=fixture.modal;
  oldContent.resolve(historyVersion('v1','old document content'));await pendingContent;
  assert.equal(fixture.modal,current);assert.equal(current.querySelector('[data-version-detail]').innerHTML,'');
});

test('artifact history ignores old-project requests and errors after another dialog opens',async()=>{
  const pending=deferred();let rejectContent;
  const failed=new Promise((resolve,reject)=>{rejectContent=reject;});
  let loading=true;
  const fixture=historyFixture(async path=>{
    if(path.endsWith('project-context'))return structuredClone(context);
    if(path.endsWith('/versions'))return loading?pending.promise:[{id:'v1',version:1}];
    if(path.endsWith('/v1'))return failed;
    return artifacts;
  });
  await fixture.controller.load('repo');const old=fixture.cards[0].onclick();const oldDialog=fixture.modal;
  await fixture.controller.load('other');pending.resolve([{id:'stale',version:1}]);await old;
  assert.equal(oldDialog.querySelector('[data-version-list]').innerHTML,'');
  loading=false;await fixture.cards[0].onclick();const content=fixture.modal.querySelectorAll('[data-version]')[0].onclick();
  await fixture.cards[1].onclick();const current=fixture.modal;
  rejectContent(Error('old document failed'));await content;
  assert.equal(current.querySelector('[data-library-error]').textContent,'');
});

test('saving a document refreshes only its list and preserves current unsaved project instructions',async()=>{
  const saving=deferred(),calls=[];
  const fixture=historyFixture(async(path,options)=>{
    calls.push({path,method:options?.method});
    if(options?.method==='POST')return saving.promise;
    return path.endsWith('project-context')?structuredClone(context):artifacts;
  });
  await fixture.controller.load('repo');fixture.element.querySelector('[data-artifact-new]').onclick();
  const pending=fixture.modal.querySelector('[data-artifact-form]').onsubmit(event);
  fixture.element.querySelector('#project-instructions').value='draft typed during save';
  saving.resolve({id:'new'});await pending;
  assert.equal(fixture.closed,1);assert.match(fixture.element.innerHTML,/draft typed during save/);
  assert.equal(calls.filter(call=>call.path.endsWith('project-context')).length,1);
  assert.equal(calls.filter(call=>call.path.endsWith('/artifacts')&&!call.method).length,2);
});

test('saving a document does not close, reload or replace a different dialog or project',async()=>{
  for(const change of ['dialog','project','closed']){
    const saving=deferred(),calls=[];
    const fixture=historyFixture(async(path,options)=>{
      calls.push(path);if(options?.method==='POST')return saving.promise;
      return path.endsWith('project-context')?structuredClone(context):artifacts;
    });
    await fixture.controller.load('repo');fixture.element.querySelector('[data-artifact-new]').onclick();
    const oldModal=fixture.modal,pending=oldModal.querySelector('[data-artifact-form]').onsubmit(event);
    if(change==='dialog')fixture.element.querySelector('[data-artifact-new]').onclick();
    if(change==='project')await fixture.controller.load('other');
    if(change==='closed')oldModal.closest=()=>({hidden:true});
    const current=fixture.modal,count=calls.length;
    saving.resolve({id:'new'});await pending;
    assert.equal(fixture.modal,current,change);assert.equal(fixture.closed,0,change);assert.equal(calls.length,count,change);
  }
});
