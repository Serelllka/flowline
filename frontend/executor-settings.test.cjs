const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const FlowlineExecutors = require('./executor-config.js');
const source = fs.readFileSync(__dirname+'/app.js','utf8');

function fixture(){
  const profile={id:'cli',kind:'codex',name:'Personal <CLI>',command:'/first/codex',model:'cli-model'};
  const session={configs:[profile],infos:[{id:'cli',available:true}],changed:new Set(),drafts:new Map()};
  const requests=[];
  const context=vm.createContext({crypto,FlowlineExecutors,session,profile,icon:()=>'',requests});
  const run=script=>vm.runInContext(script,context);
  run(source.slice(0,source.indexOf("\n$$('[data-icon]')")));
  run(`settingsSession=session;
    renderExecutorSettings=renderHeader=renderNodes=renderInspector=setExecutorSettingsBusy=toast=()=>{};
    api=async(path,{body})=>{requests.push(JSON.parse(body));return requests.at(-1);};
    executorSettingsError=(_,message)=>session.error=message;`);
  const change=kind=>run(`switchExecutorKind(session,profile,${JSON.stringify(kind)})`);
  const card=()=>run('executorCard(session,profile)');
  return {session,profile,run,requests,change,card};
}

test('overview shows type, model and availability without exposing profile controls',()=>{
  const {session,card}=fixture();
  const html=card();
  assert.match(html,/Personal &lt;CLI&gt;/);
  assert.match(html,/Codex CLI · cli-model/);
  assert.match(html,/Доступен/);
  assert.match(html,/aria-expanded="false"/);
  assert.doesNotMatch(html,/data-executor-field|data-remove-executor|<input/);
  session.infos[0]={id:'cli',available:false,detail:'No <command>'};
  assert.match(card(),/No &lt;command&gt;/);
  assert.doesNotMatch(card(),/No <command>/);
});

test('a standard profile shows its name once and keeps the optional model and availability',()=>{
  const {profile,card}=fixture();
  profile.name='Codex CLI';
  assert.equal(card().match(/Codex CLI/g).length,1);
  assert.match(card(),/data-executor-summary>cli-model<\/small>/);
  profile.model='';
  assert.equal(card().match(/Codex CLI/g).length,1);
  assert.match(card(),/Доступен/);
  profile.name='Мой Codex';
  assert.match(card(),/data-executor-summary>Codex CLI<\/small>/);
});

test('each type retains its own draft and only the active configuration is saved',async()=>{
  const {profile,session,change,run,requests}=fixture();
  profile.command='/my path/codex';
  change('openai-compatible');
  assert.equal(profile.model,'');
  assert.equal(profile.command,'');
  Object.assign(profile,{baseUrl:'https://example.com',apiKeyEnv:'MY_KEY',model:'api-model'});
  change('claude');
  assert.equal(profile.command,'claude');
  assert.equal(profile.model,'');
  profile.command='/custom/claude';
  change('chatgpt');
  assert.deepEqual(FlowlineExecutors.payload([profile]),[{id:'cli',name:'Personal <CLI>',kind:'chatgpt'}]);
  profile.name='New title';
  change('openai-compatible');
  assert.equal(profile.model,'api-model');
  assert.equal(profile.apiKeyEnv,'MY_KEY');
  assert.equal(profile.baseUrl,'https://example.com');
  change('claude');
  assert.equal(profile.command,'/custom/claude');
  change('codex');
  assert.equal(profile.model,'cli-model');
  assert.equal(profile.command,'/my path/codex');
  assert.equal(profile.name,'New title');
  assert.equal(requests.length,0);
  await run('saveExecutorSettings(session)');
  assert.deepEqual(JSON.parse(JSON.stringify(requests)),[{configs:[{name:'New title',id:'cli',kind:'codex',model:'cli-model',command:'/my path/codex',apiKeyEnv:'',baseUrl:''}]}]);
  assert.equal(session.changed.size,0);
});

test('add opens the new profile and invalid settings return to the correct editor on save',async()=>{
  const {session,requests,run}=fixture();
  run("addProfile(session,'openai-compatible')");
  assert.equal(session.editing,session.configs[1].id);
  const html=run('executorCard(session,session.configs[1])');
  assert.match(html,/aria-expanded="true"/);
  assert.match(html,/data-executor-field="baseUrl"/);
  assert.doesNotMatch(html,/data-executor-field="command"/);
  session.editing='cli';
  await run('saveExecutorSettings(session)');
  assert.equal(session.editing,session.configs[1].id);
  assert.match(session.error,/модель API/);
  assert.equal(requests.length,0);
});
