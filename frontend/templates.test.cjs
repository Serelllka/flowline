const test = require('node:test');
const assert = require('node:assert/strict');
const templates = require('./templates.js');

const clone = value => JSON.parse(JSON.stringify(value));
function ai(overrides = {}) {
  return {id:'developer',name:'Разработчик',type:'ai',executor:'codex',prompt:'Implement {{changes}} using {{context}}',command:'',inputJson:'{"task":"{{changes}}","large":9007199254740993}',outputs:[{name:'result'}],...overrides};
}
function cmd(overrides = {}) {
  return {id:'checks',name:'Проверки',type:'cmd',executor:'',prompt:'',command:'input=$(cat)\nprintf "%s" "$input" | cat',inputJson:'{}',outputs:[{name:'report',source:'stdout'},{name:'stderr'},{name:'exitCode'}],...overrides};
}
function textTemplate(overrides = {}) {
  return {id:'instructions',name:'Инструкции',type:'text',text:'  Review {{changes}}\nKeep this literal.\n',inputJson:'{}',outputs:[{name:'text'}],...overrides};
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

test('new AI and CMD templates expose their execution-specific defaults', () => {
  const first = templates.fresh('ai','first','codex');
  const second = templates.fresh('ai','second','claude');
  assert.equal(first.id,'first');
  assert.equal(first.name,'');
  assert.equal(first.type,'ai');
  assert.equal(first.executor,'codex');
  assert.equal(first.inputJson,'{}');
  assert.deepEqual(first.outputs,[{name:'result'}]);
  first.outputs[0].name = 'changed';
  assert.equal(second.outputs[0].name,'result');

  const shell = templates.fresh('cmd','shell','must-not-be-used');
  assert.equal(shell.type,'cmd');
  assert.equal(shell.executor,'');
  assert.equal(shell.prompt,'');
  assert.equal(shell.inputJson,'{}');
  assert.deepEqual(shell.outputs,[{name:'stdout',source:'stdout'},{name:'stderr',source:'stderr'},{name:'exitCode',source:'exitCode'}]);
});

test('instances have fresh node/output IDs and remain independent of template edits or deletion', () => {
  const definition = ai();
  const original = clone(definition);
  let sequence = 0;
  const newID = kind => `${kind}_${++sequence}`;
  const first = templates.instantiate(definition,newID,40,80);
  const second = templates.instantiate(definition,newID,300,160);
  assert.deepEqual(definition,original);
  assert.equal(first.name,definition.name);
  assert.equal(first.prompt,definition.prompt);
  assert.equal(first.inputJson,definition.inputJson);
  assert.equal(first.executor,'codex');
  assert.equal(first.type,'ai');
  assert.equal(first.x,40);
  assert.equal(first.y,80);
  assert.equal(second.x,300);
  assert.equal(second.y,160);
  assert.deepEqual(first.inputs,{});
  assert.equal(new Set([first.id,second.id,...first.outputs.map(o => o.id),...second.outputs.map(o => o.id)]).size,4);
  assert(![first.id,second.id].includes(definition.id));

  const historical = clone(first);
  definition.name = 'Edited template';
  definition.prompt = 'Different prompt';
  definition.inputJson = '{"changed":true}';
  definition.outputs[0].name = 'different';
  second.outputs[0].name = 'edited instance';
  second.inputs.alias = {nodeId:'predecessor',outputId:'output'};
  const library = [definition];
  library.splice(0,1);
  assert.deepEqual(first,historical);
});

test('capture removes source graph bindings, positions and identities while preserving block configuration', () => {
  const node = freeze({...ai(),id:'source-node',x:700,y:900,promptSource:{nodeId:'text',outputId:'text-output'},inputs:{changes:{nodeId:'parent',outputId:'parent-output'}},outputs:[{id:'source-output',name:'result'}]});
  const source = {id:'text',type:'text',text:'Linked prompt',outputs:[{id:'text-output'}]};
  const captured = templates.capture(node,'template-copy',{nodes:[source,node]});
  assert.equal(captured.id,'template-copy');
  assert.equal(captured.name,node.name);
  assert.equal(captured.executor,node.executor);
  assert.equal(captured.prompt,source.text);
  assert.equal(captured.inputJson,node.inputJson);
  assert.deepEqual(captured.outputs,[{key:'output_1',name:'result'}]);
  for (const key of ['x','y','inputs','edges','nodeId','promptSource']) assert(!Object.hasOwn(captured,key),key);
  assert.deepEqual(templates.validate(captured),[],'references are resolved only after insertion into a graph');

  for (const type of ['',undefined,'develop','review','test','publish','prompt']) {
    const legacy = templates.capture({...node,type,inputJson:undefined},`legacy_${type || 'empty'}`);
    assert.equal(legacy.type,'ai');
    assert.equal(legacy.inputJson,'{}');
  }
});

test('CMD copies retain literal scripts and stream sources after output renaming', () => {
  const definition = freeze(cmd());
  const clean = templates.payload(definition);
  assert.equal(clean.command,definition.command);
  assert.deepEqual(clean.outputs,[{name:'report',source:'stdout'},{name:'stderr',source:'stderr'},{name:'exitCode',source:'exitCode'}]);
  assert.deepEqual(templates.validate(definition),[]);

  let id = 0;
  const node = templates.instantiate(definition,kind => `${kind}_${++id}`,10,20);
  assert.equal(node.command,definition.command);
  assert.equal(node.outputs[0].source,'stdout');
  assert.equal(node.outputs[0].name,'report');
  const captured = templates.capture(node,'reusable');
  assert.deepEqual(captured.outputs,clean.outputs.map((output,index)=>({...output,key:`output_${index+1}`})));
  assert.equal(captured.command,definition.command);
});

test('payload includes only portable configuration and preserves original JSON text', () => {
  const raw = '{ "large":9007199254740993,"exponent":1e400,"task":"{{changes}}" }';
  const source = freeze(ai({inputJson:raw,command:'unused command',updatedAt:'yesterday',x:10,y:20,inputs:{a:{nodeId:'old',outputId:'old-output'}},edges:[{from:'old',to:'new'}],outputs:[{id:'old-output',name:'result',source:'stdout'}],apiKey:'must-not-copy'}));
  const clean = templates.payload(source);
  assert.equal(clean.inputJson,raw);
  assert.equal(clean.prompt,source.prompt);
  assert.equal(clean.command,'');
  assert.deepEqual(clean.outputs,[{name:'result'}]);
  for (const key of ['updatedAt','x','y','inputs','edges','apiKey']) assert(!Object.hasOwn(clean,key),key);
  const shell = templates.payload(cmd({executor:'unused-profile',prompt:'unused prompt'}));
  assert.equal(shell.executor,'');
  assert.equal(shell.prompt,'');
  for (const definition of [ai({text:'unused'}),cmd({text:'unused'})]) assert(!Object.hasOwn(templates.payload(definition),'text'));
});

test('Text defaults, capture and instances preserve literal text and one independently named output', () => {
  const fresh = templates.fresh('text','text-default','unused-executor');
  assert.equal(fresh.type,'text');
  assert.equal(fresh.text,'');
  assert.equal(fresh.executor,'');
  assert.equal(fresh.prompt,'');
  assert.equal(fresh.command,'');
  assert.deepEqual(fresh.outputs,[{name:'text'}]);

  const source = freeze(textTemplate({executor:'unused',prompt:'unused',command:'unused',inputJson:'{invalid',promptSource:{nodeId:'old',outputId:'old-output'},inputs:{old:{nodeId:'old',outputId:'old-output'}},outputs:[{id:'source-output',name:'instructions',source:'stdout'}]}));
  const captured = templates.capture(source,'text-copy');
  assert.equal(captured.type,'text');
  assert.equal(captured.text,source.text);
  assert.equal(captured.inputJson,'{}');
  assert.equal(captured.executor,'');
  assert.equal(captured.prompt,'');
  assert.equal(captured.command,'');
  assert.deepEqual(captured.outputs,[{key:'output_1',name:'instructions'}]);
  for (const key of ['inputs','promptSource']) assert(!Object.hasOwn(captured,key),key);

  let sequence = 0;
  const first = templates.instantiate(captured,kind => `${kind}_${++sequence}`,20,40);
  const second = templates.instantiate(captured,kind => `${kind}_${++sequence}`,60,80);
  assert.equal(first.text,source.text);
  assert.equal(first.type,'text');
  assert.notEqual(first.id,second.id);
  assert.notEqual(first.outputs[0].id,second.outputs[0].id);
  captured.text = 'Changed';
  captured.outputs[0].name = 'renamed';
  assert.equal(first.text,source.text);
  assert.equal(first.outputs[0].name,'instructions');
});

test('Text validation allows empty literal strings, ignores JSON and requires one valid output', () => {
  for (const text of ['', ' \n\t', '{{unknown}}', '<script>literal</script>']) {
    assert.deepEqual(templates.validate(textTemplate({text,inputJson:'{invalid'})),[]);
  }
  for (const overrides of [{text:42},{outputs:[]},{outputs:[{name:'first'},{name:'second'}]},{outputs:[{}]},{outputs:[{name:'context'}]}]) {
    assert(templates.validate(textTemplate(overrides)).length > 0,JSON.stringify(overrides));
  }
});

test('Text form exposes an escaped textarea and a single output without execution or JSON controls', () => {
  const html = templates.form(textTemplate({text:'</textarea><script>{{literal}}</script>'}),[]);
  assert.match(html,/<option value="text" selected>Text<\/option>/);
  assert.match(html,/id="template-text"/);
  assert.match(html,/&lt;\/textarea&gt;&lt;script&gt;\{\{literal\}\}&lt;\/script&gt;/);
  assert.equal((html.match(/data-template-output=/g) || []).length,1);
  assert.doesNotMatch(html,/id="template-(?:executor|prompt|command|json|add-output)"|data-template-(?:remove|source)=|<script>/);
});

test('validation rejects incomplete configurations and unsafe or ambiguous output definitions', () => {
  assert.deepEqual(templates.validate(ai()),[]);
  assert.deepEqual(templates.validate(cmd()),[]);
  const invalid = [
    ai({name:''}), ai({name:'   '}), ai({name:'x'.repeat(201)}), ai({type:'typo'}),
    ai({executor:''}), ai({prompt:'   '}), cmd({command:''}),
    ...['','{','[]','null','true','42','"text"','{} {}'].map(inputJson => ai({inputJson})),
    ai({outputs:[]}), ai({outputs:Array.from({length:101},(_,i) => ({name:`out_${i}`}))}),
    ...['','bad name','bad.name','0result','context','repository','branch','commit','pull_request'].map(name => ai({outputs:[{name}]})),
    ai({outputs:[{name:'same'},{name:'same'}]}),
    cmd({outputs:[{name:'report',source:'unknown'}]}), cmd({outputs:[{name:'report'}]})
  ];
  for (const definition of invalid) {
    assert(templates.validate(definition).length > 0,JSON.stringify(definition));
  }
});

test('template forms escape user-controlled values and display only relevant execution settings', () => {
  const html = templates.form(ai({name:'<img src=x onerror=alert(1)>',prompt:'</textarea><script>alert(1)</script>',inputJson:'{"html":"<svg>"}',outputs:[{name:'" autofocus onfocus="alert(1)'}]}),[{id:'codex',name:'Codex <img>',available:true}]);
  assert.match(html,/&lt;img/);
  assert.match(html,/&lt;\/textarea&gt;&lt;script&gt;/);
  assert.match(html,/&lt;svg&gt;/);
  assert.match(html,/&quot; autofocus onfocus=&quot;/);
  assert.doesNotMatch(html,/<img|<script|<svg/);
  assert.match(html,/template-executor/);
  assert.match(html,/template-prompt/);
  assert.doesNotMatch(html,/id="template-command"/);

  const shell = templates.form(cmd(),[]);
  assert.match(shell,/template-command/);
  assert.doesNotMatch(shell,/id="template-executor"|id="template-prompt"/);
});

// Small event-binding harness: markup escaping is checked separately above.
function controllerHarness(api) {
  const controls = new Map();
  const element = {
    innerHTML:'',
    classList:{add() {}},
    querySelector(selector) {
      if (selector.startsWith('#') && !this.innerHTML.includes(`id="${selector.slice(1)}"`)) return null;
      if (!controls.has(selector)) controls.set(selector,{value:'',disabled:false,hidden:true,textContent:'',focus() {}});
      return controls.get(selector);
    },
    querySelectorAll(selector) {
      if (selector === '[data-template-output]') return [...this.innerHTML.matchAll(/data-template-output="(\d+)"/g)].map(([,index]) => {
        const input = this.querySelector(`[data-template-output="${index}"]`);
        input.dataset = {templateOutput:index};
        return input;
      });
      return selector === 'input,textarea,select,button' ? [...controls.values()] : [];
    }
  };
  let controller, closed = 0, sequence = 0;
  controller = templates.create({
    element,api,getExecutors:() => [{id:'codex',name:'Codex',available:true}],
    newID:kind => `${kind}_${++sequence}`,openModal() {},
    closeModal() { closed++; controller.dismiss(); },
    modalHeader:() => '',getModal:() => element,onUse() {},icon:() => ''
  });
  return {controller,element,get closed() { return closed; }};
}

test('controller retains edited draft on failed save and persists it only after a successful retry', async () => {
  const calls = [];
  let rejectRequest;
  const harness = controllerHarness((url,options) => {
    calls.push({url,...options});
    if (calls.length === 1) return new Promise((resolve,reject) => { rejectRequest = reject; });
    return Promise.resolve({...JSON.parse(options.body),updatedAt:'saved'});
  });
  const definition = freeze(ai());
  const {controller,element} = harness;
  controller.hydrate([definition]);
  controller.edit(definition);
  const name = element.querySelector('#template-name');
  name.value = 'Updated developer';
  name.oninput();
  const pending = controller.save();
  assert.equal(name.disabled,true);
  await controller.save();
  assert.equal(calls.length,1,'duplicate submit must not send another save');
  rejectRequest(new Error('SQLite unavailable'));
  await pending;
  assert.equal(controller.editing,true);
  assert.equal(harness.closed,0);
  assert.equal(name.disabled,false);
  assert.equal(element.querySelector('#template-error').textContent,'SQLite unavailable');
  assert.equal(element.querySelector('#template-error').hidden,false);
  assert.match(element.innerHTML,/<div class="modal-actions">\s*<p[^>]*id="template-error"[^>]*role="alert"/);
  assert.equal(controller.items[0].name,definition.name);

  await controller.save();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],calls[0],'retry must preserve the exact draft and raw JSON');
  assert.equal(calls[1].url,'/templates/developer');
  assert.equal(calls[1].method,'PUT');
  assert.equal(JSON.parse(calls[1].body).name,'Updated developer');
  assert.equal(JSON.parse(calls[1].body).inputJson,definition.inputJson);
  assert.equal(controller.items[0].name,'Updated developer');
  assert.equal(definition.name,'Разработчик');
  assert.equal(controller.editing,false);
  assert.equal(harness.closed,1);
});

test('controller switches execution types, saves edited Text and displays it in the library', async () => {
  const saved = [];
  const {controller,element} = controllerHarness(async (url,options) => {
    const payload = JSON.parse(options.body);
    saved.push(payload);
    return payload;
  });
  controller.hydrate([]);
  controller.edit(ai({inputJson:'{invalid'}));
  element.querySelector('#template-type').onchange({target:{value:'text'}});
  assert.equal(element.querySelector('#template-add-output'),null);
  assert.equal(element.querySelector('#template-json'),null);
  const field = element.querySelector('#template-text');
  field.value = '  <b>{{literal}}</b>\n';
  field.oninput();
  const output = element.querySelectorAll('[data-template-output]')[0];
  output.value = 'instructions';
  output.oninput();
  await controller.save();
  assert.equal(saved[0].text,field.value);
  assert.equal(saved[0].inputJson,'{}');
  assert.equal(saved[0].type,'text');
  assert.deepEqual(saved[0].outputs,[{name:'instructions'}]);
  assert.match(element.innerHTML,/<span class="template-kind">Text<\/span>/);
  assert.match(element.innerHTML,/&lt;b&gt;\{\{literal\}\}&lt;\/b&gt;/);
  assert.doesNotMatch(element.innerHTML,/<b>/);

  controller.edit(saved[0]);
  element.querySelector('#template-type').onchange({target:{value:'cmd'}});
  await controller.save();
  assert.equal(saved[1].type,'cmd');
  assert.equal(saved[1].command,templates.fresh('cmd','unused').command);
  assert.equal(saved[1].outputs.length,3);
  assert(!Object.hasOwn(saved[1],'text'));

  controller.edit(saved[1]);
  element.querySelector('#template-type').onchange({target:{value:'ai'}});
  await controller.save();
  assert.equal(saved[2].type,'ai');
  assert.equal(saved[2].executor,'codex');
  assert.equal(saved[2].prompt,templates.fresh('ai','unused').prompt);
  assert.deepEqual(saved[2].outputs,[{name:'result'}]);
  assert(!Object.hasOwn(saved[2],'text'));
});

test('controller captures a block as a new portable template without modifying the block', async () => {
  let saved;
  const {controller} = controllerHarness(async (url,options) => {
    saved = {url,body:JSON.parse(options.body)};
    return saved.body;
  });
  const node = freeze({...cmd(),id:'node-original',x:30,y:60,inputs:{input:{nodeId:'parent',outputId:'value'}},outputs:[{id:'output-original',name:'report',source:'stdout'}]});
  controller.hydrate([]);
  controller.capture(node);
  await controller.save();
  assert.equal(saved.url,'/templates/template_1');
  assert.equal(saved.body.id,'template_1');
  assert.equal(saved.body.command,node.command);
  assert.deepEqual(saved.body.outputs,[{key:'output_1',name:'report',source:'stdout'}]);
  for (const key of ['x','y','inputs']) assert(!Object.hasOwn(saved.body,key),key);
  assert.equal(node.id,'node-original');
  assert.equal(node.outputs[0].id,'output-original');
});

test('condition capture rejects unsupported templates instead of converting them to AI', () => {
  assert.throws(() => templates.capture({type:'condition',name:'Condition',inputJson:'{"result":false}'},'saved'),/Условие/);
});

test('JSON output format survives capture, template storage and instantiation',()=>{
  const source=ai({outputs:[{name:'report',id:'out',format:'json'}]});
  const definition=templates.capture(source,'t');
  const payload=templates.payload(definition);
  const block=templates.instantiate(payload,kind=>kind+'-id',0,0);
  assert.equal(block.outputs[0].format,'json');
  assert.notEqual(block.outputs[0].id,'out');
});
