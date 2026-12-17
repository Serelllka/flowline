'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fields = require('./node-artifacts.js');

function panelFixture({single = {}, lists = {}} = {}) {
  return {
    querySelector: selector => single[selector] || null,
    querySelectorAll: selector => lists[selector] || [],
  };
}
function callbacks(extra = {}) {
  const counts = {changed:0,render:0};
  return {counts, changed:() => counts.changed++, render:() => counts.render++, newID:() => 'new-declaration', ...extra};
}
const sources = [{nodeId:'source-stable-id',nodeName:'Разработчик',declarationId:'declaration-stable-id',name:'Спецификация',kind:'markdown'}];

test('documents use readable sources, grouped details and no visible declaration IDs', () => {
  const node = {type:'ai',artifactInputs:[{name:'spec',nodeId:sources[0].nodeId,declarationId:sources[0].declarationId}],artifactOutputs:[{id:'private-declaration-id',name:'Документ',kind:'markdown',outputId:'output-stable-id'}],outputs:[{id:'output-stable-id',name:'Ответ'}]};
  const before = structuredClone(node);
  const html = fields.form(node,{sources});
  assert.match(html,/data-config-section="documents"/);
  assert.match(html,/data-config-section="document-json"/);
  assert.match(html,/Разработчик \/ Спецификация/);
  assert.match(html,/>Документы <span class="config-summary">2/);
  assert.doesNotMatch(html,/private-declaration-id/);
  assert.deepEqual(node,before);
});

test('missing refs and unknown formats stay selected and visible without resetting saved values', () => {
  const node = {type:'review',artifactInputs:[{name:'spec',nodeId:'gone-node',declarationId:'gone-doc'}],artifactOutputs:[{id:'stable',name:'Custom',kind:'custom-format',outputId:'gone-output'}],checkPolicy:{decisionOutputId:'old-decision',feedbackOutputId:'old-feedback'}};
  const before = structuredClone(node);
  const html = fields.form(node);
  assert.match(html,/Источник недоступен/);
  assert.match(html,/<option value="custom-format" selected>Неизвестный формат: custom-format/);
  assert.match(html,/<option value="gone-output" selected>Результат недоступен/);
  assert.match(html,/<option value="old-decision" selected>Результат недоступен/);
  assert.match(html,/data-config-section="check-policy"/);
  assert.deepEqual(node,before);
});

test('legacy AI gets checking controls while Text and Condition do not get inputs', () => {
  for (const type of [undefined,'','develop','review','test','publish','prompt']) assert.match(fields.form({type}),/check-policy-enabled/);
  assert.doesNotMatch(fields.form({type:'text'}),/node-artifact-inputs|document-source|check-policy-enabled/);
  assert.equal(fields.form({type:'condition'}),'');
});

test('source picker adds exact stable refs with a unique alias, removal preserves other pins', () => {
  const pin = {name:'document',versionId:'custom-version-id',extra:{keep:true}};
  const node = {type:'ai',artifactInputs:[pin]};
  const select = {value:'0'}, add = {}, remove = {dataset:{documentRemove:'1'}};
  const panel = panelFixture({single:{'#document-source':select,'#add-document-input':add},lists:{'[data-document-remove]':[remove]}});
  const options = callbacks({sources});
  fields.bind(panel,node,options);
  select.onchange();
  assert.equal(add.disabled,false);
  add.onclick();
  assert.deepEqual(node.artifactInputs[1],{name:'document_2',nodeId:sources[0].nodeId,declarationId:sources[0].declarationId});
  remove.onclick();
  assert.deepEqual(node.artifactInputs,[pin]);
  assert.deepEqual(options.counts,{changed:2,render:2});
  select.value = '';
  select.onchange();
  assert.equal(add.disabled,true);
  add.onclick();
  assert.equal(node.artifactInputs.length,1);
});

test('invalid raw JSON preserves existing bindings and the editable draft', () => {
  const node = {artifactInputs:[{name:'spec',versionId:'stable-version',custom:'preserve'}]};
  const before = structuredClone(node);
  const input = {value:'[{broken'}, error = {hidden:true};
  const options = callbacks();
  fields.bind(panelFixture({single:{'#node-artifact-inputs':input,'#artifact-input-error':error}}),node,options);
  input.onchange();
  assert.deepEqual(node,before);
  assert.equal(input.value,'[{broken');
  assert.equal(error.hidden,false);
  assert.ok(error.textContent);
  assert.deepEqual(options.counts,{changed:0,render:0});
  input.value = '[{"name":"spec","versionId":"stable-version","custom":"preserve"},{"name":"report","nodeId":"missing","declarationId":"custom-declaration"}]';
  input.onchange();
  assert.equal(error.hidden,true);
  assert.equal(node.artifactInputs[0].custom,'preserve');
  assert.equal(node.artifactInputs[1].declarationId,'custom-declaration');
  assert.match(fields.form(node),/Источник недоступен/);
});

test('library selection preserves exact version pins and passes names for alias selection', () => {
  const node = {artifactInputs:[{name:'spec',versionId:'old'}]};
  const button = {}, pin = {name:'report',versionId:'custom-version',custom:'keep'};
  let captured;
  fields.bind(panelFixture({single:{'#pick-artifact-input':button}}),node,callbacks({pickVersion:(callback,options) => { captured = options; callback(pin); }}));
  button.onclick();
  assert.deepEqual(captured,{reservedNames:['spec']});
  assert.equal(node.artifactInputs[1],pin);
});

test('changing declaration names preserves custom ID and result references', () => {
  const item = {id:'custom-declaration',name:'Before',kind:'custom',outputId:'custom-result'};
  const name = {}, kind = {}, output = {}, remove = {};
  const row = panelFixture({single:{'[data-declaration-name]':name,'[data-declaration-kind]':kind,'[data-declaration-output]':output,'[data-declaration-remove]':remove}});
  row.dataset = {declaration:'0'};
  const node = {artifactOutputs:[item]};
  fields.bind(panelFixture({lists:{'[data-declaration]':[row]}}),node,callbacks());
  name.oninput({target:{value:'After'}});
  assert.deepEqual(item,{id:'custom-declaration',name:'After',kind:'custom',outputId:'custom-result'});
});

test('parser rejects malformed objects and partial conflicting source identities', () => {
  for (const value of ['[null]','[{}]','[{"name":"doc","versionId":"v","nodeId":"n"}]','[{"name":"doc","declarationId":"d"}]']) assert.throws(() => fields.parseInputs(value));
});

test('invalid document and checker sections open despite saved disclosure preferences', () => {
  const html = fields.form({type:'ai',artifactInputs:[{name:'spec',nodeId:'missing',declarationId:'missing'}],checkPolicy:{}});
  assert.match(html,/data-config-section="documents" open data-config-error="true"/);
  assert.match(html,/data-config-section="check-policy" open data-config-error="true"/);
  const publication = fields.form({type:'text',artifactOutputs:[{id:'d',name:'Doc',kind:'custom'}]});
  assert.match(publication,/data-config-section="documents" open data-config-error="true"/);
});

test('unfinished JSON survives rerenders with validation error until repaired', () => {
  const node = {type:'ai',artifactInputs:[{name:'spec',versionId:'v1'}]};
  const input = {value:'[{unfinished'}, error = {};
  const options = callbacks();
  fields.bind(panelFixture({single:{'#node-artifact-inputs':input,'#artifact-input-error':error}}),node,options);
  input.oninput();
  assert.equal(options.counts.changed,1);
  assert.ok(fields.validationError(node));
  node.name = 'Renamed';
  const html = fields.form(node);
  assert.match(html,/\[\{unfinished<\/textarea>/);
  assert.match(html,/data-config-section="document-json" open data-config-error="true"/);
  assert.match(html,/data-config-section="documents" open data-config-error="true"/);
  assert.deepEqual(node.artifactInputs,[{name:'spec',versionId:'v1'}]);
  input.value = '[{"name":"fixed","versionId":"v2"}]';
  input.oninput();
  assert.equal(fields.validationError(node),'');
  assert.deepEqual(node.artifactInputs,[{name:'fixed',versionId:'v2'}]);
  input.onchange();
  assert.doesNotMatch(fields.form(node),/unfinished/);
});

test('valid raw JSON stays literal after change and rerender until bindings are edited', () => {
  const node = {type:'ai'};
  const literal = '[  { "name" : "doc", "versionId" : "v1" }  ]';
  const input = {value:literal}, error = {}, remove = {dataset:{documentRemove:'0'}};
  fields.bind(panelFixture({single:{'#node-artifact-inputs':input,'#artifact-input-error':error},lists:{'[data-document-remove]':[remove]}}),node,callbacks());
  input.oninput();
  input.onchange();
  assert.equal(fields.validationError(node),'');
  assert.ok(fields.form(node).includes('[  { &quot;name&quot; : &quot;doc&quot;, &quot;versionId&quot; : &quot;v1&quot; }  ]'));
  remove.onclick();
  assert.deepEqual(node.artifactInputs,[]);
  assert.doesNotMatch(fields.form(node),/versionId/);
});
