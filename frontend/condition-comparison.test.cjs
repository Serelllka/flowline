const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('condition editor switches comparison operators, keeps aliases and handles plain text safely', () => {
  const node = {id:'check',name:'Review',type:'condition',inputJson:'{{reply}}',inputs:{reply:{nodeId:'cmd',outputId:'out'}}};
  const source = {id:'cmd',type:'cmd',name:'Test',outputs:[{id:'out',name:'stdout'}]};
  const pipeline = {id:'p',nodes:[source,node],edges:[{from:'cmd',to:'check'}]};
  const fields = {'#nodes':{},'#canvas-empty':{}};
  const section = {dataset:{configSection:'condition-json'}};
  const document = {querySelector:id => fields[id],querySelectorAll:() => [section]};
  const context = vm.createContext({document,icon:()=>'',FlowlineGraph:require('./graph.js'),Event,pipeline,node});
  const run = script => vm.runInContext(script,context);
  const app = fs.readFileSync(__dirname+'/app.js','utf8');
  run(app.slice(0,app.indexOf("\n$$('[data-icon]')")));
  run('pipelines=[pipeline]; activeId=pipeline.id; renderHeader=renderEdges=renderMinimap=()=>{}');
  const render = () => {
    const html = run('renderConditionForm(node)');
    for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) {
      fields['#'+id] = {value:'',focus(){},dispatchEvent(e){this['on'+e.type]();}};
    }
    const json = fields['#node-input-json'];
    json.oninput = () => {node.inputJson=json.value;};
    run('bindConditionFields(document,node)');
    return html;
  };
  const change = (id,value,event='change') => {
    const field = fields['#condition-'+id];
    field.value = value;
    field.dispatchEvent(new Event(event));
  };

  render();
  assert.equal(fields['#condition-source'].value,'cmd.stdout');
  assert.equal(fields['#condition-operator'].value,'boolean');
  assert.equal(fields['#condition-expected-field'].hidden,true);
  assert.equal(node.inputJson,'{{reply}}');
  change('operator','eq');
  change('expected','OK','input');
  assert.deepEqual(JSON.parse(node.inputJson),{source:'{{reply}}',operator:'eq',value:'OK'});
  assert.equal(fields['#condition-expected-field'].hidden,false);
  assert.match(fields['#nodes'].innerHTML,/Test \/ stdout = «OK»/);
  assert.doesNotMatch(fields['#nodes'].innerHTML,/JSON · result|result: true/);
  change('operator','ne');
  assert.match(fields['#nodes'].innerHTML,/Test \/ stdout ≠ «OK»/);
  render();
  assert.equal(fields['#condition-operator'].value,'ne');
  assert.equal(fields['#condition-expected'].value,'OK');
  change('expected','</textarea><script>','input');
  assert.doesNotMatch(render(),/<script>/);
  assert.doesNotMatch(fields['#nodes'].innerHTML,/<script>/);
  change('operator','boolean');
  assert.match(fields['#nodes'].innerHTML,/JSON · result/);
  assert.equal(node.inputJson,'{{reply}}');
});
