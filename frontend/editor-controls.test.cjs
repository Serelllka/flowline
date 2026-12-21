const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const graph = require('./graph.js');
const templates = require('./templates.js');
const source = fs.readFileSync(__dirname+'/app.js','utf8');
const example = require('../examples/task-iteration/pipeline.json');

// Run the actual editor event handlers with fixed dimensions and no HTTP requests.
function editor(pipeline = {id:'p',nodes:[],edges:[],viewport:{x:0,y:0,zoom:1}}) {
  const elements = new Map(), keys = {}, events = {};
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector,{
      hidden:false,style:{},dataset:{},value:'',classList:{toggle(){},remove(){}},
      addEventListener(){},toggleAttribute(){},querySelector:get,querySelectorAll:() => [],
      getBoundingClientRect:() => ({left:0,top:0,width:1056,height:510})
    });
    return elements.get(selector);
  };
  const menu = get('#pipeline-menu');
  Object.assign(menu,{id:'pipeline-menu',dataset:{view:'editor'},hasAttribute:()=>false});
  const sandbox = vm.createContext({
    pipeline,crypto,FlowlineGraph:graph,FlowlineChatGPT:require('./chatgpt.js'),FlowlineTemplates:templates,FlowlineContinuation:require('./run-continuation.js'),
    icon:() => '',document:{querySelector:get,querySelectorAll:selector => selector==='[data-view]' ? [menu] : [],addEventListener:(name,fn) => keys[name]=fn},
    window:{addEventListener:(name,fn) => events[name]=fn,matchMedia:query => ({matches:menu.width <= Number(query.match(/(\d+)px/)[1])})}
  });
  const run = script => vm.runInContext(script,sandbox);
  run(source.slice(0,source.lastIndexOf('\nbootstrap();')));
  run(`ready=true; activeId=pipeline.id; pipelines=[pipeline];
    api = () => { throw Error('unexpected request'); };
    renderHeader = renderNodes = renderAll = toast = () => {};
    renderInspector = () => { $('#inspector').hidden = !selected; };
    closeModal = () => { $('#modal-overlay').hidden = true; };
    showError = e => { throw e; };`);
  for (const id of ['#modal-overlay','#inspector','#run-drawer']) get(id).hidden=true;
  get('#inspector').getBoundingClientRect=() => ({left:702});
  get('#run-drawer').getBoundingClientRect=() => ({top:270});
  const map = get('#minimap');
  Object.assign(map,{clientWidth:182,clientHeight:86,clientLeft:1,clientTop:1});
  run('restoreViewport()');
  return {run,get,map,pipeline,events,keys};
}

test('compact pipeline navigation opens drafts, keeps the desktop shortcut and exposes creation', async () => {
  const {run,get} = editor();
  const menu = get('#pipeline-menu');
  run(`draft().name='Current';
    const another=makePipeline('Other <draft>');
    pipelines.push(another); dirty.add(another.id);
    openModal=html=>{ $('#modal').innerHTML=html; $('#modal-overlay').hidden=false; };
    renderRepositorySelect=loadContext=()=>{};
    const requestAnimationFrame=()=>{};`);
  menu.width=851;
  await menu.onclick();
  assert.equal(get('#modal-overlay').hidden,true);
  for (const width of [850,390]) {
    menu.width=width;
    await menu.onclick();
    assert.match(get('#modal').innerHTML,/Current.*Other &lt;draft&gt; ·/s);
    assert.match(get('#modal').innerHTML,/Создать пайплайн/);
    get('#pipeline-choices').onclick({target:{closest:()=>({dataset:{pipeline:run('another.id')}})}});
    assert.equal(run('draft()===another'),true);
    assert.equal(get('#modal-overlay').hidden,true);
    assert.equal(run('dirty.has(another.id)'),true);
  }
  await menu.onclick();
  get('#create-pipeline').onclick();
  assert.match(get('#modal').innerHTML,/Новый пайплайн/);
  get('#pipeline-name-input').value='Created';
  get('#name-form').onsubmit({preventDefault(){}});
  assert.equal(run('draft().name'),'Created');
  assert.equal(run('pipelines.length'),3);
  get('#new-pipeline').onclick();
  assert.match(get('#modal').innerHTML,/Новый пайплайн/);
});

test('launch switches directly to results and schedules polling once, without a creation toast',async()=>{
  const {run,get} = editor();
  get('#repo-select').value='repo';
  get('#branch-select').value='main';
  await run(`draft().nodes=[makeNode('text',0,0),makeNode('cmd',300,0)];
    const recorded=[];
    toast=message=>recorded.push(message);
    api=async (path,options)=>{
      if(path==='/runs') { recorded.push(options.method); return {id:'fast'}; }
      return options.method==='PUT' ? JSON.parse(options.body) : {};
    };
    renderSidebar=()=>{};
    showRun=run=>recorded.push(run.id);
    schedulePoll=delay=>recorded.push(delay);
    startRun();`);
  assert.deepEqual([...run('recorded')],['POST','fast',100]);
});

test('history keeps direct open controls and passes both run labels and translated statuses to comparison',async()=>{
  const {run,get} = editor();
  run(`const parent = {id:'parent',pipelineId:'p',pipelineName:'Проверка',status:'paused',createdAt:'2026-03-01T10:00:00Z'};
    const child = {...parent,id:'child',parentRunId:parent.id,status:'success',createdAt:'2026-03-01T11:00:00Z'};
    runs=[parent,child];
    comparisonSelection.add(parent.id); comparisonSelection.add(child.id);
    api=async path=>path.startsWith('/runs/compare?') ?
      {left:parent,right:child,changes:[{path:'nodes/end/status',kind:'Статус',left:'waiting',right:'success'}]} :
      {snapshot:{nodes:[{id:'end',name:'Итог'}]}};
    openModal=html=>{ $('#modal').innerHTML=html; };
    renderHistory();`);
  const rows = get('#history-view').innerHTML;
  assert.equal((rows.match(/class="history-open"/g) || []).length,2);
  assert.match(rows,/data-run-detail="child">Открыть/);
  assert.match(rows,/class="history-name"><details data-history-id="child"/);
  await get('#compare-history').onclick();
  const comparison = get('#modal').innerHTML;
  assert.match(comparison,/Исходный запуск.*Продолжение/s);
  assert.match(comparison,/Итог · Статус · Ожидание → Успешно/);
  assert.ok(comparison.includes(run('formatTime(parent.createdAt)')));
  assert.ok(comparison.includes(run('formatTime(child.createdAt)')));
});

test('clicking the minimap or fitting the full iteration never rewrites the saved view or positions', () => {
  const pipeline = structuredClone(example);
  pipeline.viewport.zoom = .35;
  const before = structuredClone(pipeline);
  const {run,get,map} = editor(pipeline);
  assert.equal(map.innerHTML.match(/data-map-node=/g).length,pipeline.nodes.length);
  const last = pipeline.nodes.at(-1);
  map.onclick({target:{dataset:{mapNode:last.id}}});
  assert.equal(run('selected'),last.id);
  assert.equal(run('pan.x')+(last.x+118)*run('zoom'),351);
  assert.equal(get('.canvas-bottom').style.marginRight,'354px');
  const firstFrame = map.innerHTML;
  map.onclick({target:map,clientX:92,clientY:44});
  assert.notEqual(map.innerHTML,firstFrame);
  assert.equal(run('zoom'),1);
  run('closeInspector(); fitCanvas()');
  for (const node of pipeline.nodes) {
    const {x,y} = run('pan'), scale = run('zoom');
    assert.ok(x+node.x*scale >= 0 && x+(node.x+236)*scale <= 1056,node.name);
    assert.ok(y+node.y*scale >= 0 && y+(node.y+210)*scale <= 510,node.name);
  }
  get('#run-drawer').hidden = false;
  run('renderMinimap()');
  assert.equal(get('.canvas-bottom').style.marginBottom,'240px');
  assert.equal(run('dirty.size'),0);
  assert.deepEqual(pipeline,before);
});

test('finding the final step centers it after dismissing an overlay and beside a desktop inspector', () => {
  for (const [left,width,height,inspectorLeft,center] of [[62,328,540,72,226],[224,1056,510,926,575]]) {
    const {run,get,pipeline} = editor(structuredClone(example));
    const before = structuredClone(pipeline), last = pipeline.nodes.at(-1);
    get('#canvas').getBoundingClientRect=()=>({left,top:200,width,height});
    get('#inspector').getBoundingClientRect=()=>({left:inspectorLeft,width:left+width-inspectorLeft-10});
    run('locateNode(draft().nodes.at(-1))');
    assert.equal(run('selected'),last.id);
    if (width===328) run('closeInspector()');
    const scale=run('zoom'), x=left+run('pan.x')+last.x*scale, y=run('pan.y')+last.y*scale;
    assert.equal(x+118*scale,center);
    assert.ok(x>=left && x+236*scale<=left+width);
    assert.ok(y>=0 && y+210*scale<=height);
    assert.equal(run('dirty.size'),0);
    assert.deepEqual(pipeline,before);
  }
});

test('mobile snapshot search frames the card clear of the toolbar, zoom controls and drawer', () => {
  const {run,get,pipeline}=editor(structuredClone(example));
  const before=structuredClone(pipeline), last=pipeline.nodes.at(-1);
  const top=292, left=62, width=328, height=552;
  get('#canvas').getBoundingClientRect=()=>({left,top,width,height});
  get('.canvas-toolbar').getBoundingClientRect=()=>({top:top+16,bottom:top+50});
  const drawer=get('#run-drawer');
  drawer.hidden=false;
  let freeHeight=164;
  const drawerTop=()=>drawer.style.maxHeight ? Number(drawer.style.maxHeight.match(/100% - (\d+)px/)[1])-8 : freeHeight;
  drawer.getBoundingClientRect=()=>({top:top+drawerTop(),height:height-drawerTop()-8});
  get('.zoom-tools').getBoundingClientRect=()=>({left:left+20,right:left+174,top:top+drawerTop()-53,bottom:top+drawerTop()-16});
  run(`snapshotRun={snapshot:clone(draft())};
    renderRunDrawer=()=>{}; runDrawer={selectNode(id){this.nodeId=id;}};`);
  for (freeHeight of [164,345,28]) {
    run('locateNode(graph().nodes.at(-1))');
    assert.equal(run('runDrawer.nodeId'),last.id);
    const scale=run('zoom'), x=run('pan.x')+last.x*scale, y=run('pan.y')+last.y*scale;
    assert.ok(x>=0 && x+236*scale<=width);
    assert.ok(y>=50 && y+210*scale<=drawerTop());
    assert.ok(y+210*scale<=drawerTop()-53 || x>=174);
    assert.equal(!!drawer.style.maxHeight,freeHeight===28);
  }
  assert.equal(run('dirty.size'),0);
  assert.deepEqual(pipeline,before);
  assert.equal(run('JSON.stringify(graph())===JSON.stringify(draft())'),true);
});

test('projected card and viewport bounds share one reversible scale including negative coordinates', () => {
  const nodes=[{x:-600,y:-150},{x:2800,y:90}];
  const view={left:-100,top:-900,right:2100,bottom:400};
  const {cards,frame,point}=graph.minimapLayout(nodes,view,182,86);
  assert.ok(cards[0].x < frame.x && cards[0].y > frame.y);
  assert.ok(cards[1].x > frame.x+frame.width);
  for (const rect of [frame,...cards]) {
    assert.ok(rect.x>=7.99 && rect.y>=7.99 && rect.x+rect.width<=174.01 && rect.y+rect.height<=78.01);
  }
  const center=point(frame.x+frame.width/2,frame.y+frame.height/2);
  assert.ok(Math.abs(center.x-1000)<1e-8 && Math.abs(center.y+250)<1e-8);
  assert.ok(Math.abs(frame.width/frame.height-2200/1300)<1e-8);
});

test('template and palette insertion find visible grid positions and keep every existing card in place', () => {
  for (const zoom of [.35,1,1.5]) {
    const {run,pipeline} = editor();
    run('pan={x:83,y:185}; zoom='+zoom);
    for (const type of ['text','cmd','ai','condition','cmd','text']) {
      const previous = structuredClone(pipeline.nodes);
      if (!previous.length) run("insertPaletteNode(null,FlowlineTemplates.fresh('text','tpl'))");
      else run(`insertPaletteNode('${type}')`);
      const node = pipeline.nodes.at(-1), pan = run('pan'), scale = run('zoom');
      assert.equal(node.type,type);
      assert.ok(node.x%10===0 && node.y%10===0);
      assert.ok(node.x*scale+pan.x>=0 && (node.x+236)*scale+pan.x<=702);
      assert.ok(node.y*scale+pan.y>=60 && (node.y+210)*scale+pan.y<=410);
      for (const old of previous) assert.ok(Math.abs(node.x-old.x)>=236 || Math.abs(node.y-old.y)>=210);
      assert.equal(JSON.stringify(pipeline.nodes.slice(0,-1)),JSON.stringify(previous));
    }
  }
});

test('returning to project drafts keeps the selected library until the editor changes repository', () => {
  const {run} = editor();
  run(`projectLibrary={repositoryId:'',load(id){this.repositoryId=id;}};
    contextSelection.repositoryId='one'; setView('project');`);
  assert.equal(run('projectLibrary.repositoryId'),'one');
  run(`projectLibrary.repositoryId='two'; setView('editor'); setView('project');`);
  assert.equal(run('projectLibrary.repositoryId'),'two');
  run(`setView('editor'); contextSelection.repositoryId='three'; setView('project');`);
  assert.equal(run('projectLibrary.repositoryId'),'three');
});

test('Ctrl/Cmd+S and unload protection follow the visible editor, including project drafts and dialogs', () => {
  const {run,get,events,keys} = editor();
  const calls = [];
  run(`projectLibrary={saveContext:()=>document.querySelector('#project-view').save(),hasUnsavedChanges:()=>true};
    savePipeline=()=>document.querySelector('#editor-view').save();`);
  for (const id of ['project','editor']) get('#'+id+'-view').save=()=>calls.push(id);
  const press = overrides => {
    let prevented = false;
    keys.keydown({target:{tagName:'TEXTAREA'},metaKey:true,key:'s',preventDefault(){prevented=true;},...overrides});
    assert.ok(prevented);
  };
  run("view='project'");
  press();
  run("view='history'"); press();
  run("view='templates'"); press();
  run("view='editor'; snapshotRun={snapshot:pipeline}"); press();
  run('snapshotRun=null');
  get('#modal-overlay').hidden=false;
  const document = run('document');
  document.querySelector = selector => selector.includes('data-artifact-form') ? null : get(selector);
  press();
  document.querySelector = get;
  get('#modal [data-artifact-form] button[type="submit"]').click=()=>calls.push('artifact');
  press();
  get('#modal-overlay').hidden=true;
  press({metaKey:false,ctrlKey:true,key:'ы',code:'KeyS'});
  press({repeat:true});
  assert.deepEqual(calls,['project','artifact','editor']);
  let blocked=false;
  events.beforeunload({preventDefault(){blocked=true;}});
  assert.ok(blocked);
});

test('bulk assignment shows all seven choices, requires a model and only changes checked drafts on submit',async () => {
  const {run,get,pipeline} = editor(structuredClone(example));
  const before = structuredClone(pipeline);
  const requests = [];
  const form = get('#repair-form'), fields = get('#repair-fields');
  let boxes = [];
  form.querySelectorAll = selector => selector === '[data-repair-node]' ? boxes : [];
  fields.insertAdjacentHTML = () => {};
  get('#modal').open = html => {
    boxes = [...html.matchAll(/checked value="(\d+)" data-repair-node/g)].map(([,value]) => ({value,checked:true}));
    get('#modal-overlay').hidden=false;
  };
  fields.load = url => { requests.push(url); return {models:[{id:'m'}]}; };
  run(`executors=[{id:'chat',kind:'chatgpt',available:true,name:'ChatGPT',agentAvailable:true}];
    openModal=html=>$('#modal').open(html);
    api=url=>$('#repair-fields').load(url);
    showExecutorRepair();`);
  await Promise.resolve();
  const apply = get('#repair-apply'), toggle = get('#repair-toggle');
  assert.equal(boxes.length,7);
  assert.equal(get('#repair-count').textContent,'Выбрано 7 из 7');
  assert.ok(apply.disabled);
  form.onsubmit({preventDefault(){}});
  toggle.onclick();
  assert.ok(boxes.every(box=>!box.checked));
  assert.equal(toggle.textContent,'Выбрать все');
  const model = get('#repair-chatgpt-model');
  model.value='m'; model.onchange();
  assert.ok(apply.disabled);
  toggle.onclick();
  boxes[1].checked=false; boxes[1].onchange();
  assert.equal(get('#repair-count').textContent,'Выбрано 6 из 7');
  assert.equal(apply.disabled,false);
  assert.deepEqual(pipeline,before);
  form.onsubmit({preventDefault(){}});
  assert.equal(pipeline.nodes.filter(node=>node.executor==='chat' && node.chatgptModel==='m').length,6);
  assert.equal(run('dirty.size'),1);
  assert.deepEqual(requests,['/chatgpt/models']);
});
