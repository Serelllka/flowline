const test = require('node:test');
const assert = require('node:assert/strict');
const chatgpt = require('./chatgpt.js');
const templates = require('./templates.js');
const profiles = require('./executor-config.js');

const profile = {kind:'chatgpt',id:'account',name:'ChatGPT',available:true,agentAvailable:true};
const loginURL = 'https://auth.openai.com/api/accounts/authorize?state=xyz&client_id=client';

function controls() {
  const elements = new Map();
  const field = name => {
    if (!elements.has(name)) elements.set(name,{dataset:{}});
    return elements.get(name);
  };
  return {field, container:{querySelector:selector => field(selector.slice('#node-chatgpt-'.length))}};
}

test('ChatGPT profile saves only its name, type and stable ID', () => {
  const [clean] = profiles.payload([{...profile,apiKey:'secret',token:'secret',apiKeyEnv:'TOKEN',command:'some-cli',baseUrl:'https://example.com',model:'unused'}]);
  assert.deepEqual(clean,{kind:'chatgpt',name:'ChatGPT',id:'account'});
  assert.deepEqual(profiles.validate([clean]),[]);
});

test('ChatGPT template captures mode and model through insertion, drops them on executor change', () => {
  const source = {...templates.fresh('ai','source',profile.id),name:'Тест',chatgptMode:'agent',chatgptModel:'my-model'};
  source.outputs[0].id = 'result';
  const captured = templates.capture(source,'t');
  const copy = templates.instantiate(captured,kind => kind + '1',0,0);
  assert.equal(copy.chatgptMode,'agent');
  assert.equal(copy.chatgptModel,'my-model');
  assert.match(templates.form(captured,[profile]),/id="template-chatgpt-mode"/);
  assert.match(templates.form(captured,[profile]),/my-model/);
  chatgpt.selectProfile(copy,{kind:'codex'});
  assert.equal('chatgptModel' in copy,false);
  assert.equal('chatgptMode' in copy,false);
  assert.equal(captured.chatgptMode,'agent');
  assert.equal(chatgpt.fields('template',copy,{kind:'codex'}),'');
});

test('models preserve saved unavailable values and only explicit choices modify the draft',async () => {
  const {container,field} = controls();
  const node = {chatgptModel:'old',chatgptMode:'agent'};
  let changed = 0;
  await chatgpt.bindFields(container,'node',node,{...profile,agentAvailable:false},async () => ({models:[{id:'m',name:'Model <img>'}]}),() => changed++);
  assert.match(field('model').innerHTML,/old.*сохранена/);
  assert.match(field('model').innerHTML,/Model &lt;img&gt;/);
  assert.equal(field('agent-error').hidden,false);
  assert.equal(field('error').hidden,false);
  assert.equal(changed,0);
  assert.deepEqual(node,{chatgptModel:'old',chatgptMode:'agent'});
  field('model').value = 'm'; field('model').onchange();
  field('mode').value = 'model'; field('mode').onchange();
  assert.equal(field('agent-error').hidden,true);
  assert.equal(field('error').hidden,true);
  assert.equal(changed,2);
  assert.deepEqual(node,{chatgptModel:'m',chatgptMode:'model'});
});

test('model picker reports access errors with retry and ignores detached editors', async () => {
  const {container,field} = controls();
  const pending = Promise.withResolvers();
  let requests = 0;
  await chatgpt.bindFields(container,'node',{},profile,async () => {
    if (!requests++) throw new Error('Войдите заново');
    return pending.promise;
  });
  assert.equal(field('error').textContent,'Войдите заново');
  assert.equal(field('retry').hidden,false);
  const retry = field('retry').onclick();
  field('model').isConnected = false;
  pending.resolve({models:[{id:'stale'}]});
  await retry;
  assert.doesNotMatch(field('model').innerHTML,/stale/);
});

test('login refuses other origins, credentials and non-HTTPS URLs', () => {
  for (const url of ['http://auth.openai.com','https://auth.openai.com.example.com','javascript:alert(1)','https://user:pass@auth.openai.com','https://auth.openai.com:8443']) {
    assert.throws(() => chatgpt.authorizeURL(url));
  }
  assert.equal(chatgpt.authorizeURL(loginURL),loginURL);
});

test('blocked login tab still exposes a safe link, completes once and supports disconnect', async () => {
  let state, completed = false;
  const panel = chatgpt.account({
    active:() => true,open:() => null,draw:value => { state = value; },
    api:async (path,options) => {
      if (path === '/chatgpt/status') return {connected:true,email:'<test>'};
      assert.deepEqual(options,{method:'POST',body:'{}'});
      if (path === '/chatgpt/connect') return {url:loginURL};
      if (path === '/chatgpt/disconnect') return {connected:false};
      throw new Error('unexpected path');
    },
    onStatus:(status,done) => { completed = done; }
  });
  await panel.request('connect');
  assert.equal(state.status.pending,true);
  assert.match(chatgpt.accountHTML(state,false,false),/target="_blank" rel="noopener noreferrer"/);
  await panel.request();
  assert.equal(completed,true);
  assert.equal(state.url,'');
  assert.match(chatgpt.accountHTML(state,false,false),/&lt;test&gt;/);
  await panel.request('disconnect');
  assert.equal(state.status.connected,false);
  panel.stop();
});

test('connected account is ready to select without adding or saving a profile', () => {
  const html = chatgpt.accountHTML({status:{connected:true,signedIn:true}},false,false);
  assert.match(html,/Отключить/);
  assert.doesNotMatch(html,/Добавить профиль|Сохранить профили/);
});

test('a signed-in account without subscription access can consent again or sign out', () => {
  const html = chatgpt.accountHTML({status:{signedIn:true,connected:false,error:'Требуется разрешение'}},false,false);
  assert.match(html,/Разрешить доступ/);
  assert.match(html,/Отключить/);
  assert.doesNotMatch(html,/Добавить профиль/);
});

test('late polling cannot reconnect after disconnect or change a closed dialog',async () => {
  const pending = Promise.withResolvers(), rendered = [];
  const connection = chatgpt.account({
    active:() => true,draw:state => rendered.push(state),onStatus:() => {},
    api:path => path === '/chatgpt/status' ? pending.promise : Promise.resolve({connected:false})
  });
  const slow = connection.request();
  await connection.request('disconnect');
  pending.resolve({connected:true});
  await slow;
  assert.equal(rendered.length,2);
  assert.equal(rendered.at(-1).status.connected,false);
  const late = connection.request();
  connection.stop();
  await late;
  assert.equal(rendered.length,2);
});
