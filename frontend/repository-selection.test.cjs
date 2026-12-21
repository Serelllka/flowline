const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/app.js','utf8');
const repositories = [{id:'first',name:'repo'},{id:'second',name:'second'}];
const branches = [{name:'main',sha:'abc'},{name:'feature',sha:'def'}];
const localOnly = 'origin не указывает на GitHub: ожидается github.com/owner/repository';

// A new JS realm per reload, with the same tab's storage and a real default
// selection of the first option unless an explicit placeholder is selected.
async function editor(storage, context = {branches}, repos = repositories) {
  const elements = new Map(), requests = [];
  function get(selector) {
    if (!elements.has(selector)) elements.set(selector,{
      value:'', hidden:true, dataset:{}, classList:{toggle() {},add() {},remove() {}},
      addEventListener() {}, setAttribute() {}, getAttribute() {},querySelectorAll:() => [],
      set innerHTML(html) {
        this.html = html;
        const options = [...html.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
        this.value = (options.find(option => option[2].includes('selected')) || options[0])?.[1] || '';
      },
      get innerHTML() { return this.html; }
    });
    return elements.get(selector);
  }
  const sandbox = vm.createContext({
    document:{querySelector:get,querySelectorAll:() => [],addEventListener() {}},window:{addEventListener() {}},
    icon:() => '',FlowlineGraph:require('./graph.js'),sessionStorage:{
      getItem:key => storage.get(key) ?? null,setItem:(key,value) => storage.set(key,value)
    },
    request:async url => {
      requests.push(url);
      if (url.startsWith('/bootstrap')) return {repositories:[...repos],pipelines:[{id:'p',nodes:[{type:'cmd'}],edges:[]}]};
      if (url === '/repositories') return repositories[1];
      if (context instanceof Error) throw context;
      return context;
    }
  });
  const run = script => vm.runInContext(script,sandbox);
  run(source.slice(0,source.lastIndexOf('\nbootstrap();')));
  await run(`api = request;
    renderAll = restoreViewport = schedulePoll = toast = closeModal = openModal = () => {};
    showError = error => { throw error; };
    bootstrap();`);
  return {run,get,requests};
}

test('block finder starts disabled and becomes available only for a loaded nonempty graph',async () => {
  const html = fs.readFileSync(__dirname + '/index.html','utf8');
  assert.match(html,/<button\b[^>]*id="find-node"[^>]*\bdisabled\b[^>]*>/);
  const {run,get} = await editor(new Map());
  assert.equal(get('#find-node').disabled,false);
  run('draft().nodes = []; renderHeader()');
  assert.equal(get('#find-node').disabled,true);
});

test('adding a repository remembers only its ID and branch in this tab across reloads',async () => {
  const storage = new Map();
  const ui = await editor(storage,{branches},repositories.slice(0,1));
  assert.equal(storage.size,0);
  ui.run('addRepositoryModal()');
  ui.get('#repository-path').value = '/private/path';
  await ui.get('#repository-form').onsubmit({preventDefault() {}});
  assert.equal(ui.get('#repo-select').value,'second');
  assert.equal(storage.size,1);
  assert.deepEqual(JSON.parse([...storage.values()][0]),{repositoryId:'second',branch:'main'});
  const reloaded = await editor(storage);
  assert.equal(reloaded.get('#repo-select').value,'second');
  assert.equal(reloaded.requests.at(-1),'/repositories/second/context');
  reloaded.get('#branch-select').value = 'feature';
  reloaded.get('#branch-select').onchange();
  const again = await editor(storage);
  assert.equal(again.get('#branch-select').value,'feature');
  assert.equal(again.get('#run-button').disabled,false);
  assert.equal((await editor(new Map())).get('#repo-select').value,'first');
});

test('missing repository or branch blocks run until the user chooses the replacement',async () => {
  const storage = new Map();
  const initial = await editor(storage);
  initial.get('#repo-select').value = 'second';
  await initial.get('#repo-select').onchange();
  const missing = await editor(storage,{branches},repositories.slice(0,1));
  assert.equal(missing.requests.length,1);
  assert.equal(missing.get('#run-button').disabled,true);
  assert.match(missing.get('#context-message').textContent,/репозиторий недоступен/);
  missing.get('#repo-select').value = 'first';
  await missing.get('#repo-select').onchange();
  assert.equal(missing.get('#run-button').disabled,false);
  const stale = await editor(storage,{branches:branches.slice(1)});
  await stale.run('loadContext()');
  assert.equal(stale.get('#branch-select').value,'');
  assert.equal(stale.get('#run-button').disabled,true);
  assert.match(stale.get('#context-message').textContent,/main.*недоступна/);
  stale.get('#branch-select').value = 'feature';
  stale.get('#branch-select').onchange();
  assert.equal(stale.get('#run-button').disabled,false);
  assert.equal(stale.get('#context-message').hidden,true);
});

test('local origin has inline details, access errors and PR mismatches remain visible',async () => {
  const storage = new Map();
  const local = await editor(storage,{branches,prError:localOnly});
  assert.equal(local.get('#pr-local-info').hidden,false);
  assert.equal(local.get('#context-message').hidden,true);
  assert.equal(local.get('#run-button').disabled,false);
  local.run('openModal = html => { document.querySelector("#modal").innerHTML = html; }');
  local.get('#pr-local-info').onclick();
  assert.match(local.get('#modal').innerHTML,/origin не указывает/);
  const denied = await editor(storage,{branches,prError:'403 denied'});
  assert.equal(denied.get('#pr-local-info').hidden,true);
  assert.equal(denied.get('#context-message').textContent,'403 denied');
  const error = await editor(storage,new Error('Нет доступа к Git'));
  assert.equal(error.get('#context-message').textContent,'Нет доступа к Git');
  assert.equal(error.get('#run-button').disabled,true);
  const pr = await editor(storage,{branches,pullRequests:[{number:42,head:'feature',base:'main'}]});
  pr.get('#pr-select').value='42';
  pr.get('#pr-select').onchange();
  assert.match(pr.get('#context-message').textContent,/PR #42/);
  assert.equal(pr.get('#run-button').disabled,true);
});

test('viewing a snapshot cannot replace the tab selection, including on return to editor',async () => {
  const storage = new Map();
  const ui = await editor(storage,{branches,prError:localOnly});
  await ui.run("selectRepository('second')");
  ui.get('#branch-select').value = 'feature';
  ui.get('#branch-select').onchange();
  const before = [...storage];
  ui.run(`setView = renderRunDrawer = () => {};
    showRun({context:{repository:{name:'first'},branch:'main',pr:{number:1,head:'main',base:'release'}}});`);
  assert.equal(ui.get('#pr-local-info').hidden,true);
  assert.equal(ui.get('#branch-select').disabled,true);
  assert.deepEqual([...storage],before);
  await ui.run(`openPipeline('p'); Promise.resolve();`);
  assert.equal(ui.get('#repo-select').value,'second');
  assert.equal(ui.get('#branch-select').value,'feature');
  assert.equal(ui.get('#pr-select').value,'');
  assert.deepEqual([...storage],before);
});
