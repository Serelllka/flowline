const test=require('node:test');
const assert=require('node:assert/strict');
const continuation=require('./run-continuation.js');
const templates=require('./templates.js');
const fields=require('./node-artifacts.js');
const renderParts = (...args) => Object.values(fields.parts(...args)).join('');

test('continuation chooses selected attempt checkpoint and preserves literal input JSON precision',()=>{
 const run={id:'parent',checkpointId:'latest'};
 const request=continuation.request(run,'node',{inputCheckpointId:'attempt-input'},{promptEnabled:true,prompt:'Literal {{not-expanded}}',inputEnabled:true,inputJson:'{"id":9007199254740993}'});
 assert.equal(request.checkpointId,'attempt-input');
 assert.deepEqual(request.overrides.nodes.node,{prompt:'Literal {{not-expanded}}',inputJson:'{"id":9007199254740993}'});
 assert.deepEqual(run,{id:'parent',checkpointId:'latest'});
});
test('continuation of pending node uses run checkpoint with no implicit edits',()=>{
 assert.deepEqual(continuation.request({checkpointId:'paused'},'pending',{}),{checkpointId:'paused',startNodeId:'pending',overrides:{nodes:{}}});
 assert.throws(()=>continuation.request({},'node',{}),/точки/);
 assert.throws(()=>continuation.request({checkpointId:'x'},'node',{}, {inputEnabled:true,inputJson:'[]'}),/объектом/);
 assert.throws(()=>continuation.request({checkpointId:'x'},'node',{}, {artifactsEnabled:true,artifactInputs:'{}'}),/массивом/);
});
test('continuation pins chosen project revision and artifact versions explicitly',()=>{
 const value=continuation.request({checkpointId:'saved'},'node',{}, {artifactsEnabled:true,artifactInputs:'[{"name":"spec","versionId":"v2"}]',projectContextRevisionId:'context-3'});
 assert.equal(value.overrides.projectContextRevisionId,'context-3');
 assert.deepEqual(value.overrides.nodes.node.artifactInputs,[{name:'spec',versionId:'v2'}]);
});
test('template capture and instantiate remap check and artifact references to fresh instance IDs',()=>{
 const node={id:'node',name:'Check',type:'ai',executor:'cli',prompt:'Test',inputJson:'{}',outputs:[{id:'old-decision',name:'decision'},{id:'old-feedback',name:'feedback'}],artifactInputs:[{name:'private',versionId:'private-version'}],artifactOutputs:[{id:'old-declaration',name:'Report',kind:'markdown',outputId:'old-feedback'},{id:'file',name:'File',kind:'text',path:'report.txt'}],checkPolicy:{decisionOutputId:'old-decision',feedbackOutputId:'old-feedback'}};
 const saved=templates.capture(node,'portable');
 assert.equal(saved.artifactInputs,undefined);
 assert.deepEqual(saved.checkPolicy,{decisionOutputKey:'output_1',feedbackOutputKey:'output_2'});
 assert.deepEqual(templates.validate(saved),[]);
 let id=0;const next=prefix=>`${prefix}-${++id}`,first=templates.instantiate(saved,next,0,0),second=templates.instantiate(saved,next,0,0);
 for(const result of [first,second]){assert.equal(result.checkPolicy.decisionOutputId,result.outputs[0].id);assert.equal(result.artifactOutputs[0].outputId,result.outputs[1].id);assert.equal(result.artifactOutputs[1].path,'report.txt');assert.equal(result.artifactOutputs[0].key,undefined);assert.equal(result.outputs[0].key,undefined);}
 assert.notEqual(first.artifactOutputs[0].id,second.artifactOutputs[0].id);
 assert.notEqual(first.outputs[0].id,second.outputs[0].id);
 assert.equal(node.artifactOutputs[0].id,'old-declaration');
});
test('template validation rejects dangling checker and artifact output keys',()=>{
 const value={name:'Check',type:'ai',executor:'cli',prompt:'Check',inputJson:'{}',outputs:[{key:'answer',name:'answer'}],checkPolicy:{decisionOutputKey:'gone',feedbackOutputKey:'answer'},artifactOutputs:[{key:'report',name:'Report',kind:'text',outputKey:'missing'}]};
 assert.equal(templates.validate(value).length,2);
});
test('artifact inputs reject mixed version/source, duplicate aliases and missing identities',()=>{
 assert.deepEqual(fields.parseInputs('[{"name":"spec","versionId":"v1"},{"name":"report","nodeId":"check","declarationId":"report"}]').length,2);
 for(const input of ['{}','[{"name":"spec"}]','[{"name":"spec","versionId":"v1","nodeId":"check","declarationId":"d"}]','[{"name":"a","versionId":"1"},{"name":"a","versionId":"2"}]'])assert.throws(()=>fields.parseInputs(input));
});
test('artifact and checker forms escape values and do not add inputs to Text or Condition',()=>{
 const text=renderParts({type:'text',outputs:[],artifactOutputs:[{id:'d',name:'<script>',kind:'text',path:'<file>'}]});
 assert.match(text,/&lt;script&gt;/);assert.doesNotMatch(text,/node-artifact-inputs/);assert.doesNotMatch(text,/<script>/);
 assert.equal(renderParts({type:'condition'}),'');
 assert.match(renderParts({type:'ai',outputs:[],checkPolicy:{}}),/data-check-field/);
});

function surface() {
 const nodes=new Map();
 return {innerHTML:'',querySelector(selector){if(!nodes.has(selector))nodes.set(selector,{value:'',checked:false,disabled:false,hidden:false,textContent:'',innerHTML:''});return nodes.get(selector);},querySelectorAll(){return [];}};
}
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
test('project loading discards out-of-order results from a different repository',async()=>{
 const library=require('./project-library.js'),element=surface(),modal=surface(),requests=[];
 const controller=library.create({element,getModal:()=>modal,api:path=>{const wait=deferred();requests.push({path,...wait});return wait.promise;},getRepositories:()=>[{id:'a',name:'Alpha'},{id:'b',name:'Beta'}],openModal(){},closeModal(){},modalHeader:()=>''});
 const first=controller.load('a'),second=controller.load('b');
 requests[2].resolve({revision:2,instructions:'Beta instructions',artifacts:[]});requests[3].resolve([{id:'b-doc',name:'Beta document',kind:'text'}]);await second;
 requests[0].resolve({revision:1,instructions:'Alpha instructions',artifacts:[]});requests[1].resolve([]);await first;
 assert.equal(controller.repositoryId,'b');assert.match(element.innerHTML,/Beta instructions/);assert.doesNotMatch(element.innerHTML,/Alpha instructions/);
});
test('changing continuation overrides while preview is in flight invalidates its response',async()=>{
 const modal=surface(),preview=deferred();let calls=0;
 const controller=continuation.create({api:()=>{calls++;return preview.promise;},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'request',onCreated(){}});
 await controller.open({id:'run',checkpointId:'point',snapshot:{nodes:[{id:'node',name:'AI',type:'ai',inputJson:'{}'}]}},'node',{});
 const form=modal.querySelector('[data-continuation-form]'),button=modal.querySelector('[data-continuation-create]');
 const pending=form.onsubmit({preventDefault(){}});form.oninput();preview.resolve({hash:'old',rerunNodeIds:['node'],reusedNodeIds:[],errors:[]});await pending;
 assert.equal(button.disabled,true);assert.equal(modal.querySelector('[data-continuation-preview]').innerHTML,'');assert.equal(calls,1);
});
test('continuation retry preserves request ID and exact preview payload after server failure',async()=>{
 const modal=surface(),calls=[];let successes=0,attempt=0;
 const controller=continuation.create({api:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});if(path.endsWith('continuation-preview'))return {hash:'verified',rerunNodeIds:['node'],reusedNodeIds:[],errors:[]};if(++attempt===1)throw Error('temporary failure');return {id:'child'};},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'stable-id',onCreated(){successes++;}});
 await controller.open({id:'run',checkpointId:'point',snapshot:{nodes:[{id:'node',name:'Text',type:'text'}]}},'node',{});
 await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
 await modal.querySelector('[data-continuation-create]').onclick();assert.equal(successes,0);assert.match(modal.querySelector('[data-continuation-error]').textContent,/temporary/);
 await modal.querySelector('[data-continuation-create]').onclick();assert.equal(successes,1);
 assert.deepEqual(calls[1].body,calls[2].body);assert.equal(calls[1].body.requestId,'stable-id');assert.equal(calls[1].body.previewHash,'verified');
});

test('preview validation errors prevent continuation creation and bound prompts use literal override',async()=>{
 const modal=surface(),calls=[];
 const controller=continuation.create({api:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return {hash:'invalid',rerunNodeIds:[],reusedNodeIds:[],errors:['Restart earlier']};},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'request',onCreated(){throw Error('must not create');}});
 const node={id:'node',name:'AI',type:'ai',prompt:'draft',promptSource:{nodeId:'producer',outputId:'out'}};
 await controller.open({id:'run',checkpointId:'point',snapshot:{nodes:[node]}},'node',{inputCheckpointId:'attempt',prompt:'effective prompt'});
 modal.querySelector('[data-override-prompt]').checked=true;modal.querySelector('[data-continuation-prompt]').value='Literal {{value}}';
 await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
 await modal.querySelector('[data-continuation-create]').onclick();
 assert.equal(calls.length,1);assert.equal(calls[0].body.overrides.nodes.node.prompt,'Literal {{value}}');assert.equal(calls[0].body.checkpointId,'attempt');assert.equal(node.promptSource.nodeId,'producer');assert.equal(modal.querySelector('[data-continuation-create]').disabled,true);
});

test('prompt override starts from effective instructions, never assembled request or later producer output',()=>{
 const node={id:'ai',prompt:'inline instructions',promptSource:{nodeId:'text',outputId:'stable-output'}};
 const run={snapshot:{nodes:[node,{id:'text',outputs:[{id:'stable-output',name:'renamed'}]}]},nodes:{text:{outputs:{renamed:'later document'}}}};
 const attempt={prompt:'assembled instructions + project context + JSON',inputJsonText:'{"predecessors":{"text":{"renamed":"exact old document"}}}'};
 assert.equal(continuation.effectivePrompt(run,node,attempt),'exact old document');
 assert.equal(continuation.effectivePrompt(run,node,{prompt:attempt.prompt}), '');
 assert.equal(continuation.effectivePrompt(run,node,{inputs:{'text.renamed':'saved legacy source'}}),'saved legacy source');
 assert.equal(continuation.effectivePrompt(run,{id:'ai',prompt:'inline'},attempt),'inline');
 run.continuationOverrides={nodes:{ai:{prompt:'literal override'}}};
 assert.equal(continuation.effectivePrompt(run,node,attempt),'literal override');
 run.continuationOverrides.nodes.ai.prompt='';
 assert.equal(continuation.effectivePrompt(run,node,attempt),'');
});

test('inherited attempt resolution follows exact archived attempt IDs recursively and rejects missing provenance',async()=>{
 const source={id:'original',nodes:{ai:{attemptId:'later',inputCheckpointId:'wrong'}},attempts:{ai:[{attemptId:'original-attempt',inputCheckpointId:'original-cut'}]}};
 const middle={id:'middle',nodes:{ai:{attemptId:'middle-attempt',inheritedFrom:{runId:'original',nodeId:'ai',attemptId:'original-attempt'}}}};
 const calls=[],api=async path=>{calls.push(path);return path==='/runs/middle'?middle:source;};
 const resolved=await continuation.sourceAttempt({id:'selected'},'ai',{inheritedFrom:{runId:'middle',nodeId:'ai',attemptId:'middle-attempt'}},api);
 assert.equal(resolved.run.id,'original');assert.equal(resolved.attempt.inputCheckpointId,'original-cut');assert.deepEqual(calls,['/runs/middle','/runs/original']);
 await assert.rejects(()=>continuation.sourceAttempt({},'ai',{inheritedFrom:{runId:'original',nodeId:'ai',attemptId:'missing'}},api),/недоступна/);
});

test('source-mode continuation retains selected child overrides and sends source-owned checkpoint',async()=>{
 const modal=surface(),calls=[];
 const original={id:'original',snapshot:{nodes:[{id:'ai',name:'AI',type:'ai',prompt:'original'}]},nodes:{ai:{attemptId:'attempt',inputCheckpointId:'source-cut'}}};
 const selected={id:'child',snapshot:{nodes:[{id:'ai',name:'AI',type:'ai',prompt:'original'}]},continuationOverrides:{projectContextRevisionId:'context-child',nodes:{ai:{prompt:'child instructions',inputJson:'{"child":true}'},later:{prompt:'downstream child change'}}}};
 const before=JSON.stringify(selected);
 const controller=continuation.create({api:async(path,options)=>{calls.push({path,body:options?.body&&JSON.parse(options.body)});if(path==='/runs/original')return original;return {hash:'verified',errors:[],rerunNodeIds:['ai'],reusedNodeIds:[]};},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'request',onCreated(){}});
 await controller.open(selected,'ai',{inheritedFrom:{runId:'original',nodeId:'ai',attemptId:'attempt'}});
 assert.match(modal.innerHTML,/Продолжить из исходной попытки/);assert.equal(calls.length,0);
 await modal.querySelector('[data-source-attempt]').onclick();
 assert.match(modal.innerHTML,/child instructions/);assert.match(modal.innerHTML,/Родитель нового запуска: original/);
 modal.querySelector('[data-override-prompt]').checked=true;modal.querySelector('[data-continuation-prompt]').value='new literal instructions';
 await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
 assert.equal(calls[1].path,'/runs/original/continuation-preview');assert.equal(calls[1].body.checkpointId,'source-cut');
 assert.deepEqual(calls[1].body.overrides,{projectContextRevisionId:'context-child',nodes:{ai:{prompt:'new literal instructions',inputJson:'{"child":true}'},later:{prompt:'downstream child change'}}});assert.equal(JSON.stringify(selected),before);
});

test('ordinary child continuation sends only new changes so earlier overrides remain reusable',async()=>{
 const modal=surface(),calls=[];
 const run={id:'child',checkpointId:'after-b',snapshot:{nodes:[{id:'a',type:'text'},{id:'b',type:'ai'},{id:'c',name:'C',type:'ai',prompt:'Test'}]},continuationOverrides:{nodes:{b:{prompt:'Earlier child change'}}}};
 const controller=continuation.create({api:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return {hash:'verified',errors:[],rerunNodeIds:['c'],reusedNodeIds:['a','b']};},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'request',onCreated(){}});
 await controller.open(run,'c',{inputCheckpointId:'c-input'});
 await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
 assert.equal(calls[0].path,'/runs/child/continuation-preview');
 assert.deepEqual(calls[0].body.overrides,{nodes:{}});
 modal.querySelector('[data-override-prompt]').checked=true;
 modal.querySelector('[data-continuation-prompt]').value='New C instructions';
 await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
 assert.deepEqual(calls[1].body.overrides,{nodes:{c:{prompt:'New C instructions'}}});
 assert.equal(run.continuationOverrides.nodes.b.prompt,'Earlier child change');
});

test('legacy AI execution types expose editable prompt, JSON and artifact controls in continuation',async()=>{
 for(const type of ['prompt','develop','review','test','publish']) {
  const modal=surface(),calls=[];
  const controller=continuation.create({api:async(path,options)=>{calls.push(JSON.parse(options.body));return {hash:'verified',errors:[],rerunNodeIds:['legacy'],reusedNodeIds:[]};},openModal:html=>modal.innerHTML=html,closeModal(){},modalHeader:()=>'',getModal:()=>modal,newID:()=> 'request',onCreated(){}});
  await controller.open({id:'v2-run',checkpointId:'cut',snapshot:{nodes:[{id:'legacy',type,name:'Legacy',prompt:'Existing instructions'}]}},'legacy',{});
  assert.match(modal.innerHTML,/data-continuation-prompt/,type);
  assert.match(modal.innerHTML,/data-continuation-input/,type);
  assert.match(modal.innerHTML,/data-continuation-artifacts/,type);
  modal.querySelector('[data-override-prompt]').checked=true;
  modal.querySelector('[data-continuation-prompt]').value='Updated instructions';
  await modal.querySelector('[data-continuation-form]').onsubmit({preventDefault(){}});
  assert.deepEqual(calls[0].overrides.nodes.legacy,{prompt:'Updated instructions'},type);
 }
});
