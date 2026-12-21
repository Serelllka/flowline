const test = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('./run-continuation.js');

function fixture(changes, {reverse=false, unavailable=false}={}) {
  const parent = {id:'one',pipelineName:'План <A>',createdAt:'first'};
  const child = {id:'two',parentRunId:'one',pipelineName:'План B',createdAt:'second'};
  const [left,right] = reverse ? [child,parent] : [parent,child];
  const calls = [];
  let html;
  const controller = create({
    statusNames:{success:'Успешно',waiting:'Ожидание'},formatTime:value=>'Дата '+value,
    openModal:value=>{html=value;},modalHeader:title=>'<h2>'+title+'</h2>',
    api:async path=>{
      calls.push(path);
      if(path.startsWith('/runs/compare?'))return {left,right,changes};
      if(unavailable)throw Error('missing');
      return {snapshot:{nodes:path==='/runs/one' ? [{id:'end',name:'Итог <A>'}] : [{id:'end',name:'Итог B'},{id:'extra',name:'Проверка'}]}};
    }
  });
  return {calls,async render(){await controller.compare(left.id,right.id);return html;}};
}

test('comparison labels both runs, uses snapshot block names and localizes only statuses',async()=>{
  const changes = [
    {kind:'Статус',path:'nodes/end/status',left:'success',right:'waiting'},
    {kind:'Промпт',path:'nodes/end/prompt',left:'success',right:'<script>'}
  ];
  const before = structuredClone(changes);
  const fixtureUI=fixture(changes);
  const html=await fixtureUI.render();
  assert.match(html,/Исходный запуск.*План &lt;A&gt;.*Дата first.*Продолжение.*План B.*Дата second/s);
  assert.match(html,/Итог &lt;A&gt; → Итог B.*Успешно → Ожидание/s);
  assert.match(html,/Технические подробности.*nodes\/end\/status.*success.*waiting/s);
  assert.doesNotMatch(html,/<summary>[^<]*nodes\/|<script>|Итог <A>/);
  assert.match(html,/<pre>success<\/pre>/);
  assert.deepEqual(changes,before);
  assert.equal(fixtureUI.calls.length,3);
});

test('reverse selection preserves sides and disambiguates missing nodes from empty values',async()=>{
  const html=await fixture([{kind:'Конфигурация',path:'nodes/extra',left:{name:'Проверка'},right:{id:''}}],{reverse:true}).render();
  assert.match(html,/Продолжение.*Дата second.*Исходный запуск.*Дата first/s);
  assert.match(html,/Проверка.*Блок отсутствует/s);
  assert.match(html,/&quot;id&quot;: &quot;&quot;/);
});

test('non-node and unknown fields retain real data without requesting snapshots',async()=>{
  const ui=fixture([{kind:'Статус',path:'status',left:'success',right:'new-state'},
    {kind:'Новое поле',path:'other/status',left:false,right:0}]);
  const html=await ui.render();
  assert.match(html,/Успешно → new-state/);
  assert.match(html,/<pre>false<\/pre>.*<pre>0<\/pre>/s);
  assert.equal(ui.calls.length,1);
});

test('snapshot fetch failures leave the original comparison usable',async()=>{
  const html=await fixture([{kind:'Input',path:'nodes/end/inputJson',left:'{"n":9007199254740993}',right:null}],{unavailable:true}).render();
  assert.match(html,/9007199254740993/);
  assert.match(html,/nodes\/end\/inputJson/);
  assert.doesNotMatch(html,/Блок отсутствует/);
});

test('unrelated runs with identical names stay distinguishable and stale requests never open a modal',async()=>{
  let html,resolve;
  const summary={pipelineName:'Пайплайн',createdAt:'2026'};
  const result={left:summary,right:summary,changes:[]};
  const controller=create({
    api:()=>new Promise(done=>{resolve=done;}),
    openModal:value=>{html=value;},modalHeader:()=>''
  });
  const first=controller.compare('a','b');
  controller.dismiss();
  resolve(result);
  await first;
  assert.equal(html,undefined);
  const second=controller.compare('b','c');
  resolve(result);
  await second;
  assert.match(html,/Запуск 1.*Запуск 2.*Изменений нет/s);
  assert.doesNotMatch(html,/Исходный запуск|Продолжение/);
});
