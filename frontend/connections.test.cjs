const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise real event handlers and edge rendering; layout is a fixed canvas rect.
function editor() {
  const elements = new Map();
  const cards = [];
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      style:{}, attributes:{}, events:{}, hidden:true,
      querySelectorAll() { return []; },
      classList:{add() {},remove() {},toggle() {}},
      addEventListener(name, handler) { this.events[name] = handler; },
      setAttribute(name, value) { this.attributes[name] = value; },
      toggleAttribute(name, force) { if (force) this.attributes[name] = ''; else delete this.attributes[name]; },
      getBoundingClientRect() { return {left:200,top:100,width:1000,height:700}; },
      setPointerCapture() {}, hasPointerCapture() { return false; }
    });
    return elements.get(selector);
  };
  Object.defineProperty(element('#edges'),'innerHTML', {
    set(html) {
      this.html = html;
      elements.delete('#connection-preview');
      if (html.includes('id="connection-preview"')) element('#connection-preview').attributes.hidden = '';
    }
  });
  const document = {
    querySelector:element, querySelectorAll:selector => selector === '[data-node]' ? cards : [],
    addEventListener(name,handler) { this[name] = handler; }
  };
  const context = vm.createContext({document,window:{addEventListener() {}},FlowlineGraph:require('./graph.js'),FlowlineExecutors:{profile:() => null},icon:() => '',requestAnimationFrame() {},setTimeout:() => 0,clearTimeout() {}});
  const run = code => vm.runInContext(code,context);
  const source = fs.readFileSync(`${__dirname}/app.js`,'utf8');
  run(source.slice(0,source.lastIndexOf('\nbootstrap();')));
  run(`const renderNodeCards = renderNodes;
    renderHeader = () => {}; renderSidebar = () => {}; renderInspector = () => {};
    renderNodes = () => renderEdges(); renderMinimap = () => {}; toast = () => {};
    pipelines = [{id:'test',nodes:[{id:'a',type:'text',name:'A',text:'Instructions',x:10,y:20,outputs:[{id:'out-a',name:'text'}]},{id:'b',type:'ai',name:'B',prompt:'Local fallback',x:500,y:40,outputs:[{id:'out-b',name:'result'}]}],edges:[]}];
    activeId = 'test'; ready = true; renderEdges();`);
  const background = {tagName:'DIV',closest:() => null};
  const portTarget = (id,kind) => ({closest(selector) {
    return selector === '[data-port]' ? {dataset:{nodeId:id,port:kind}} : null;
  }});
  const port = (id,kind = 'out') => element('#nodes').onclick({target:portTarget(id,kind)});
  return {
    run,element,port,cards,
    move(x,y) { element('#canvas').events.pointermove({clientX:x,clientY:y}); },
    hoverPort(id,kind) { element('#canvas').events.pointermove({clientX:900,clientY:700,target:portTarget(id,kind)}); },
    escape() { document.keydown({key:'Escape',target:background}); },
    blank() {
      element('#canvas').events.pointerdown({button:0,pointerId:1,clientX:400,clientY:300,target:background});
      element('#canvas').events.pointerup({pointerId:1});
    },
    visible() { return !Object.hasOwn(element('#connection-preview').attributes,'hidden'); },
    endpoint() { return element('#connection-preview').attributes.d.match(/, ([\d.-]+) ([\d.-]+)$/).slice(1).map(Number); }
  };
}

test('Text cards have only an output port; AI and CMD keep their inputs in editor and history', () => {
  const ui = editor();
  ui.run('draft().nodes.push({id:"c",type:"cmd",name:"C",x:800,y:40,outputs:[]});');
  for (const snapshot of [false,true]) {
    if (snapshot) ui.run('snapshotRun = {snapshot:clone(draft())};');
    ui.run('renderNodeCards();');
    const cards = ui.element('#nodes').innerHTML.match(/<article\b[\s\S]*?<\/article>/g);
    assert.equal(cards.length,3);
    assert.doesNotMatch(cards[0],/data-port="(?:in|prompt)"/);
    assert.match(cards[0],/data-port="out"/);
    assert.match(cards[1],/data-port="in"/);
    assert.match(cards[1],/data-port="prompt"/);
    assert.match(cards[2],/data-port="in"/);
  }
});

test('incoming connections to Text cannot mutate the graph', () => {
  for (const port of ['in','prompt']) {
    const ui = editor();
    const before = ui.run('JSON.stringify(draft())');
    ui.port('b');
    ui.port('a',port);
    assert.equal(ui.run('JSON.stringify(draft())'),before);
    assert.equal(ui.run('dirty.size'),0);
    assert.equal(ui.visible(),true);
  }
});

test('output click starts a visible preview without creating an edge or dirtying the draft', () => {
  const ui = editor();
  assert.equal(ui.visible(),false);
  ui.port('a');
  assert.equal(ui.visible(),true);
  assert.deepEqual(ui.endpoint(),[301,137]);
  assert.equal(ui.run('draft().edges.length'),0);
  assert.equal(ui.run('dirty.size'),0);
  ui.move(800,450);
  assert.deepEqual(ui.endpoint(),[600,350]);
});

test('prompt port commits the chosen Text output and draws the dependency to the AI bottom', () => {
  const ui = editor();
  ui.port('a');
  assert.equal(ui.run('dirty.size'),0);
  assert.equal(ui.run('nodeById("b").promptSource'),undefined);
  ui.hoverPort('b','prompt');
  assert.deepEqual(ui.endpoint(),[618,250]);
  assert.equal(ui.run('draft().edges.length'),0);
  ui.cards.push({dataset:{node:'b'},offsetHeight:278});
  ui.run('renderEdges();');
  assert.deepEqual(ui.endpoint(),[618,318]);
  ui.port('b','prompt');
  assert.equal(ui.run('JSON.stringify(nodeById("b").promptSource)'),'{"nodeId":"a","outputId":"out-a"}');
  assert.equal(ui.run('JSON.stringify(draft().edges)'),'[{"from":"a","to":"b"}]');
  assert.equal(ui.run('nodeById("b").prompt'),'Local fallback');
  assert.equal(ui.run('dirty.has(activeId)'),true);
  assert.equal(ui.visible(),false);
  assert.match(ui.element('#edges').html,/d="M 246 137 C [^"]+, 618 318"/);
  assert.match(ui.element('#edges').html,/\/ prompt/);
});

test('an existing dependency can become the prompt binding without a duplicate edge', () => {
  const ui = editor();
  ui.run('draft().edges = [{from:"a",to:"b"}];');
  ui.port('a');
  ui.port('b','prompt');
  assert.equal(ui.run('draft().edges.length'),1);
  assert.equal(ui.run('nodeById("b").promptSource.outputId'),'out-a');
  assert.equal(ui.run('nodeById("b").prompt'),'Local fallback');
});

test('prompt connection goes around the AI card and approaches its bottom from below', () => {
  const ui = editor();
  const path = ui.run('edgePath(nodeById("a"),nodeById("b"),"prompt")');
  const values = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  let start = values.slice(0,2);
  for (let offset = 2; offset < values.length; offset += 6) {
    const points = [start,values.slice(offset,offset+2),values.slice(offset+2,offset+4),values.slice(offset+4,offset+6)];
    for (let step = 1; step < 100; step++) {
      const t = step/100, u = 1-t;
      const [x,y] = [0,1].map(axis => u**3*points[0][axis] + 3*u*u*t*points[1][axis] + 3*u*t*t*points[2][axis] + t**3*points[3][axis]);
      assert.equal(x > 500 && x < 736 && y > 40 && y < 250,false,`connection crosses AI card at ${x},${y}`);
    }
    start = points[3];
  }
  assert.deepEqual(start,[618,250]);
});

test('prompt above Text uses a single curve without an unnecessary downward detour', () => {
  const ui = editor();
  const path = ui.run('promptPath({x:78,y:285},{x:390,y:49})');
  const values = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.equal((path.match(/C/g) || []).length,1);
  assert.deepEqual(values.slice(0,2),[78,285]);
  assert.deepEqual(values.slice(-2),[390,49]);
  assert.ok(values[2] > 78 && values[2] <= 390);
  assert.equal(values[3],285); // Leave the output horizontally.
  assert.equal(values[4],390); // Enter prompt vertically from below.
  assert.ok(values[5] > 49 && values[5] <= 285);
});

test('routed prompt curves have matching nonzero tangents at their join', () => {
  const ui = editor();
  for (const end of [{x:618,y:250},{x:618,y:137},{x:128,y:250}]) {
    const path = ui.run(`promptPath({x:246,y:137},${JSON.stringify(end)})`);
    const values = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
    assert.equal((path.match(/C/g) || []).length,2);
    const incoming = [values[6]-values[4],values[7]-values[5]];
    const outgoing = [values[8]-values[6],values[9]-values[7]];
    assert.deepEqual(incoming,outgoing);
    assert.ok(Math.hypot(...incoming) > 0);
    assert.deepEqual(values.slice(-2),[end.x,end.y]);
    assert.equal(values[10],end.x);
    assert.ok(values[11] > end.y);
  }
});

test('self, cyclic, occupied, non-AI and missing-output prompt connections do not mutate the graph', () => {
  for (const scenario of [
    {setup:'',from:'b',to:'b'},
    {setup:'draft().edges = [{from:"b",to:"a"}];',from:'a',to:'b'},
    {setup:'nodeById("b").promptSource = {nodeId:"existing",outputId:"out-existing"};',from:'a',to:'b'},
    {setup:'',from:'b',to:'a'},
    {setup:'nodeById("a").outputs = [];',from:'a',to:'b'},
    {setup:'',from:'a',to:'b',output:'missing-output'}
  ]) {
    const ui = editor();
    ui.run(scenario.setup);
    const before = ui.run('JSON.stringify(draft())');
    ui.port(scenario.from);
    if (scenario.output) ui.run(`connect(${JSON.stringify(scenario.from)},${JSON.stringify(scenario.to)},'prompt',${JSON.stringify(scenario.output)});`);
    else ui.port(scenario.to,'prompt');
    assert.equal(ui.run('JSON.stringify(draft())'),before,JSON.stringify(scenario));
    assert.equal(ui.run('dirty.size'),0);
    assert.equal(ui.visible(),true);
  }
});

test('multiple outputs require a selection before the prompt dependency is committed', () => {
  const ui = editor();
  ui.run('nodeById("a").type = "cmd"; nodeById("a").outputs = [{id:"out-a",name:"stdout"},{id:"chosen",name:"<script>stderr"}];');
  ui.port('a');
  ui.port('b','prompt');
  assert.equal(ui.element('#modal-overlay').hidden,false);
  assert.match(ui.element('#modal').innerHTML,/Результат для prompt/);
  assert.match(ui.element('#modal').innerHTML,/data-prompt-output="chosen"/);
  assert.match(ui.element('#modal').innerHTML,/&lt;script&gt;stderr/);
  assert.doesNotMatch(ui.element('#modal').innerHTML,/<script>/);
  assert.equal(ui.run('draft().edges.length'),0);
  assert.equal(ui.run('nodeById("b").promptSource'),undefined);
  assert.equal(ui.run('dirty.size'),0);
  ui.run('closeModal(); connect("a","b","prompt","chosen");');
  assert.equal(ui.run('nodeById("b").promptSource.outputId'),'chosen');
  assert.equal(ui.run('draft().edges.length'),1);
});

test('removing a prompt edge or its source clears the binding and preserves the local fallback', () => {
  for (const remove of ['removeEdge("a","b")','deleteNode("a")']) {
    const ui = editor();
    ui.port('a');
    ui.port('b','prompt');
    ui.run(`${remove};`);
    assert.equal(ui.run('draft().edges.length'),0);
    assert.equal(ui.run('nodeById("b").promptSource'),undefined);
    assert.equal(ui.run('nodeById("b").prompt'),'Local fallback');
    assert.equal(ui.visible(),false);
  }
});

test('historical prompt bindings cannot be connected, disconnected or removed', () => {
  const ui = editor();
  ui.port('a');
  ui.port('b','prompt');
  ui.run('dirty.clear(); snapshotRun = {snapshot:clone(draft())}; renderEdges();');
  const before = ui.run('JSON.stringify({draft:draft(),snapshot:snapshotRun})');
  ui.port('a');
  ui.port('b','prompt');
  ui.run('connect("a","b","prompt"); removeEdge("a","b"); deleteNode("a");');
  assert.equal(ui.run('JSON.stringify({draft:draft(),snapshot:snapshotRun})'),before);
  assert.equal(ui.run('dirty.size'),0);
  assert.equal(ui.visible(),false);
  assert.doesNotMatch(ui.element('#edges').html,/role="button"/);
});

test('preview follows the pointer through pan, zoom and source movement', () => {
  const ui = editor();
  ui.port('a');
  ui.run('pan = {x:40,y:-20}; zoom = 2;');
  ui.move(800,450);
  assert.deepEqual(ui.endpoint(),[280,185]);
  ui.run('pan.x = 100; zoom = .5; transformWorld();');
  assert.deepEqual(ui.endpoint(),[1000,740]);
  ui.run('nodeById("a").x = 50; renderEdges();');
  assert.match(ui.element('#connection-preview').attributes.d,/^M 286 137 /);
  assert.deepEqual(ui.endpoint(),[1000,740]);
});

test('choosing an input commits one edge and removes the preview', () => {
  const ui = editor();
  ui.port('a');
  ui.port('b','in');
  assert.equal(ui.visible(),false);
  assert.equal(ui.run('JSON.stringify(draft().edges)'),'[{"from":"a","to":"b"}]');
  assert.equal(ui.run('dirty.has(activeId)'),true);
  assert.match(ui.element('#edges').html,/data-from="a" data-to="b"/);
});

test('Escape, repeated output click, empty canvas and leaving the editor cancel the preview', () => {
  for (const cancel of [ui => ui.escape(),ui => ui.port('a'),ui => ui.blank(),ui => ui.run('renderHistory = () => {}; setView("history");')]) {
    const ui = editor();
    ui.port('a');
    cancel(ui);
    assert.equal(ui.visible(),false);
    assert.equal(ui.run('draft().edges.length'),0);
    assert.equal(ui.run('dirty.size'),0);
  }
});

test('rejected self, duplicate and cyclic edges keep the preview; history cannot start it', () => {
  const ui = editor();
  ui.port('a');
  ui.port('a','in');
  assert.equal(ui.visible(),true);
  assert.equal(ui.run('draft().edges.length'),0);
  ui.port('b','in');
  ui.port('a');
  ui.port('b','in');
  assert.equal(ui.visible(),true);
  assert.equal(ui.run('draft().edges.length'),1);
  ui.port('b');
  ui.port('a','in');
  assert.equal(ui.visible(),true);
  assert.equal(ui.run('draft().edges.length'),1);
  ui.escape();
  ui.run('snapshotRun = {snapshot:draft()}; renderEdges();');
  ui.port('a');
  assert.equal(ui.visible(),false);
});

function conditionEditor() {
  const ui = editor();
  ui.run(`nodeById('a').type = 'cmd';
    draft().nodes.push({id:'condition',type:'condition',name:'Condition',x:300,y:200,maxIterations:3,inputJson:'{"result":true}',outputs:[{id:'yes',name:'yes'},{id:'no',name:'no'}]});`);
  return ui;
}

test('condition renders distinct yes/no ports and previews from the selected branch', () => {
  const ui = conditionEditor();
  ui.run('renderNodeCards()');
  assert.match(ui.element('#nodes').innerHTML,/data-port="yes"/);
  assert.match(ui.element('#nodes').innerHTML,/data-port="no"/);
  ui.port('condition','yes');
  assert.deepEqual(ui.endpoint(),[591,297]);
  ui.port('condition','no');
  assert.deepEqual(ui.endpoint(),[591,345]);
  ui.port('condition','no');
  assert.equal(ui.visible(),false);
});

test('yes and no edges to one target retain branch identity and delete separately through handlers', () => {
  const ui = conditionEditor();
  for (const branch of ['yes','no']) { ui.port('condition',branch); ui.port('b','in'); }
  assert.equal(ui.run('JSON.stringify(draft().edges)'), '[{"from":"condition","to":"b","branch":"yes"},{"from":"condition","to":"b","branch":"no"}]');
  assert.match(ui.element('#edges').html,/data-branch="yes"/);
  const target = {closest:selector => selector === '[data-from]' ? {dataset:{from:'condition',to:'b',branch:'yes'}} : null};
  ui.element('#edges').onclick({target});
  assert.equal(ui.run('draft().edges.length'),1);
  assert.equal(ui.run('draft().edges[0].branch'),'no');
  let prevented = false;
  ui.element('#edges').onkeydown({key:'Enter',preventDefault() { prevented = true; },target:{closest:selector => selector === '[data-from]' ? {dataset:{from:'condition',to:'b',branch:'no'}} : null}});
  assert.equal(prevented,true);
  assert.equal(ui.run('draft().edges.length'),0);
});

test('condition back edge automatically becomes a bounded repeat while exit remains normal', () => {
  const ui = conditionEditor();
  ui.port('a'); ui.port('condition','in');
  ui.port('condition','no'); ui.port('a','in');
  ui.port('condition','yes'); ui.port('b','in');
  assert.equal(ui.run('JSON.stringify(draft().edges)'), '[{"from":"a","to":"condition"},{"from":"condition","to":"a","branch":"no","loop":true},{"from":"condition","to":"b","branch":"yes"}]');
  assert.match(ui.element('#edges').html,/no · повтор, до 3 попыток/);
  assert.equal(ui.run('FlowlineGraph.hasCycle(draft().nodes,draft().edges)'),false);
  ui.run('dirty.clear();');
  ui.port('condition','yes'); ui.port('a','in');
  assert.equal(ui.run('draft().edges.length'),3);
  assert.equal(ui.run('dirty.size'),0);
});

test('condition rejects prompt routing, legacy-loop mixing and historical edits', () => {
  const ui = conditionEditor();
  ui.port('condition','yes'); ui.port('b','prompt');
  assert.equal(ui.run('draft().edges.length'),0);
  ui.escape();
  ui.port('a'); ui.port('condition','in');
  ui.run('draft().loop = {startNodeId:"a",endNodeId:"condition"}; dirty.clear();');
  ui.port('condition','no'); ui.port('a','in');
  assert.equal(ui.run('draft().edges.length'),1);
  assert.equal(ui.run('dirty.size'),0);
  ui.run('snapshotRun = {snapshot:clone(draft()),nodes:{condition:{status:"success",branch:"yes"}}}; renderNodeCards();');
  const before = ui.run('JSON.stringify(draft())');
  ui.port('condition','no'); ui.port('b','in');
  assert.equal(ui.run('JSON.stringify(draft())'),before);
  assert.match(ui.element('#nodes').innerHTML,/data-port="yes"[^>]+disabled/);
});

test('repeat route and preview pass below the cards with their label below the return path', () => {
  const ui = conditionEditor();
  ui.cards.push({dataset:{node:'a'},offsetHeight:250},{dataset:{node:'condition'},offsetHeight:250});
  ui.run(`nodeById('a').x = 20; nodeById('a').y = 80;
    nodeById('condition').x = 600; nodeById('condition').y = 100;
    draft().edges = [{from:'a',to:'condition'}];`);
  ui.port('condition','no');
  ui.hoverPort('a','in');
  const preview = ui.element('#connection-preview').attributes.d;
  ui.port('a','in');
  const path = ui.run("edgePath(nodeById('condition'),nodeById('a'),'in','no',true)");
  assert.equal(preview,path);
  const commands = [...path.matchAll(/([MCL])\s*([^MCL]+)/g)];
  const bounds = [{x:20,y:80,width:236,height:250},{x:600,y:100,width:236,height:250}];
  const outside = ([x,y]) => {
    for (const box of bounds) assert.equal(x > box.x && x < box.x+box.width && y > box.y && y < box.y+box.height,false,`repeat crosses a card at ${x},${y}`);
  };
  let start;
  for (const [,command,text] of commands) {
    const values = text.match(/-?\d+(?:\.\d+)?/g).map(Number);
    if (command === 'M') { start = values; continue; }
    const end = values.slice(-2);
    for (let step=0;step<=100;step++) {
      const t=step/100,u=1-t;
      outside(command === 'L' ? [0,1].map(axis => u*start[axis]+t*end[axis]) : [0,1].map(axis => u**3*start[axis]+3*u*u*t*values[axis]+3*u*t*t*values[axis+2]+t**3*end[axis]));
    }
    start = end;
  }
  assert.deepEqual(start,[20,197]);
  assert.match(path,/L 20 420 /);
  assert.match(ui.element('#edges').html,/<text class="edge-label" x="428" y="442" text-anchor="middle">no · повтор/);

  ui.cards[1].offsetHeight = 400;
  ui.run('snapshotRun = {snapshot:clone(draft())}; renderEdges();');
  assert.match(ui.element('#edges').html,/L 20 570 /);
  assert.match(ui.element('#edges').html,/<text class="edge-label" x="428" y="592" text-anchor="middle">no · повтор/);
});

test('a new data edge enables the input envelope on a legacy AI role, without replacing existing JSON',()=>{
  const {run}=editor();
  run("nodeById('b').type='review'");
  assert.equal(run("nodeById('b').inputJson"),undefined);
  run("connect('a','b')");
  assert.equal(run("nodeById('b').inputJson"),'{}');
  run(`removeEdge('a','b'); nodeById('b').inputJson='{"task":"{{a.text}}"}'; connect('a','b')`);
  assert.equal(run("nodeById('b').inputJson"),'{"task":"{{a.text}}"}');
});
