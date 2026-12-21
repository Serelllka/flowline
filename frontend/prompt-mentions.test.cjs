const test = require('node:test');
const assert = require('node:assert/strict');
const {bind} = require('./prompt-mentions.js');
const graph = require('./graph.js');

function editor(options = {}) {
  const node = {id:'ai',type:'ai',inputs:{},...options.node};
  const source = (id,name) => ({id,name,outputs:[{id:'one',name:'result'}]});
  const pipeline = {
    nodes:[source('a','Автор'),source('b','Проверка <script>'),source('c','Не подключён'),node],
    edges:[{from:'a',to:node.id},{from:'b',to:node.id},{from:'c',to:node.id,loop:true}]
  };
  class Element extends EventTarget {
    children = [];
    attributes = {};
    isConnected = true;
    setAttribute(k,v) { this.attributes[k] = v; }
    removeAttribute(k) { delete this.attributes[k]; }
    append(...items) { this.children.push(...items); }
    replaceChildren() { this.children.length = 0; }
    after(el) { this.menu = el; }
    focus() {}
    scrollIntoView() {}
    setSelectionRange(start,end) { this.selectionStart=start; this.selectionEnd=end; }
    setRangeText(value,start,end) {
      this.value = this.value.slice(0,start)+value+this.value.slice(end);
      this.setSelectionRange(start+value.length,start+value.length);
    }
  }
  const field = new Element();
  field.id = 'node-prompt';
  field.ownerDocument = {createElement:()=>new Element(),getElementById:()=>field};
  const inputs = [];
  field.addEventListener('input',event => inputs.push({value:field.value,bubbles:event.bubbles}));
  const open = bind(field,{pipeline,sources:graph.availableSources(pipeline,node),tokens:graph.builtins.slice(0,5),...options,node});
  function type(value,pos=value.length) {
    field.value = value;
    field.setSelectionRange(pos,pos);
    field.dispatchEvent(new Event('input'));
  }
  function key(key) {
    const event = Object.assign(new Event('keydown',{cancelable:true}),{key});
    field.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {open,field,menu:field.menu,node,type,key,inputs};
}

test('mouse picks a connected result by name with literal labels and preserves both sides of the cursor',()=>{
  const {type,menu,field,inputs} = editor();
  type('Проверь @Пров далее',13);
  assert.equal(menu.children.length,1);
  assert.equal(menu.children[0].children[0].textContent,'Проверка <script>');
  const event = new Event('mousedown',{cancelable:true});
  menu.onmousedown(event);
  assert.equal(event.defaultPrevented,true);
  menu.children[0].onclick();
  assert.equal(field.value,'Проверь {{b.result}} далее');
  assert.equal(field.selectionStart,'Проверь {{b.result}}'.length);
  assert.deepEqual(inputs.at(-1),{value:field.value,bubbles:true});
  assert.equal(menu.hidden,true);
});

test('keyboard picks duplicate results by source, skips loop edges and honours configured aliases',()=>{
  const {type,key,field,menu} = editor({tokens:['report'],node:{inputs:{report:{nodeId:'b',outputId:'one'}}}});
  type('@result');
  assert.equal(menu.children.length,2);
  assert.ok(key('ArrowDown'));
  assert.equal(field.attributes['aria-activedescendant'],menu.children[1].id);
  assert.ok(key('Enter'));
  assert.equal(field.value,'{{report}}');
  type('@');
  key('ArrowUp');
  key('ArrowDown');
  key('Enter');
  assert.equal(field.value,'{{a.result}}');
});

test('offers Git and only supported loop tokens, leaves email, IME, empty matches and cancellation alone',()=>{
  const {type,key,menu,field} = editor();
  type('test@example');
  assert.equal(menu.hidden,true);
  type('@цикл');
  assert.equal(key('Enter'),false);
  type('@ветк');
  key('Enter');
  assert.equal(field.value,'{{branch}}');
  type('@');
  assert.equal(key('Escape'),true);
  assert.equal(key('Enter'),false);
  assert.equal(field.value,'@');
  field.dispatchEvent(Object.assign(new Event('input'),{isComposing:true}));
  assert.equal(menu.hidden,true);
  const loop = editor({tokens:graph.builtins});
  loop.type('@замечания');
  loop.key('Enter');
  assert.equal(loop.field.value,'{{loop_feedback}}');
});

test('project documents and pinned documents use JSON paths and omit dangling sources',async()=>{
  const {type,key,field,menu} = editor({
    loadProjectArtifacts:async()=>[{name:'shared',versionId:'v1'}],
    node:{artifactInputs:[{name:'manual',versionId:'v3'},{name:'lost',nodeId:'c',declarationId:'not-connected'}]}
  });
  type('@shared');
  await new Promise(resolve=>setImmediate(resolve));
  key('Enter');
  assert.equal(field.value,'artifacts.shared.content');
  type('@manual');
  key('Enter');
  assert.equal(field.value,'artifacts.manual.content');
  type('@lost');
  assert.equal(menu.children[0].textContent,'Загрузка документов…');
  field.dispatchEvent(new Event('blur'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(menu.hidden,true);
});

test('picking a library version pins the exact selection, restores cursor and rejects stale edits',()=>{
  let select, reserved, renders=0;
  const {type,key,field,node} = editor({
    projectArtifacts:[{name:'shared',versionId:'v1'}],node:{artifactInputs:[{name:'manual',versionId:'v2'}]},
    pickVersion:(callback,options)=>{ select=callback; reserved=options.reservedNames; },
    render:()=>renders++
  });
  type('@библи файл',6);
  key('Enter');
  assert.deepEqual(reserved,['shared','manual']);
  select({name:'spec',versionId:'v3'});
  assert.equal(field.value,'artifacts.spec.content файл');
  assert.equal(field.selectionEnd,'artifacts.spec.content'.length);
  assert.equal(renders,1);
  assert.deepEqual(node.artifactInputs.at(-1),{name:'spec',versionId:'v3'});
  type('@библи');
  key('Enter');
  field.value = 'more recent';
  assert.throws(()=>select({name:'old',versionId:'v4'}),/изменились/);
  assert.equal(node.artifactInputs.length,2);
});

test('the @ button opens without editing and inserts into the saved selection',()=>{
  const {type,key,field,inputs,open,menu} = editor();
  type('abcd');
  field.setSelectionRange(1,3);
  open();
  assert.equal(menu.hidden,false);
  assert.equal(inputs.length,1);
  assert.equal(field.value,'abcd');
  key('Enter');
  assert.equal(field.value,'a{{a.result}}d');
  assert.equal(inputs.length,2);
});

test('matching alias and output names appear once and document versions use library names',()=>{
  const {menu,type}=editor({tokens:['result'],node:{inputs:{result:{nodeId:'a',outputId:'one'}},artifactInputs:[{name:'doc',versionId:'v1'}]},labels:new Map([['v1',{name:'Техническое задание',version:2}]])});
  type('@');
  assert.equal(menu.children[0].children[1].textContent,'result');
  assert.equal(menu.children[2].children[0].textContent,'Техническое задание · версия 2');
});
