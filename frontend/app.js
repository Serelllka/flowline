'use strict';
const FlowlineRunDrawer = (() => {
  const tabs = ['input', 'output', 'logs'];
  const labels = {input:'Input', output:'Output', logs:'Logs'};
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const pretty = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const pre = value => `<pre>${escape(pretty(value))}</pre>`;
  const note = text => `<p class="run-empty">${escape(text)}</p>`;
  const details = (title, value) => `<details class="result-section"><summary>${escape(title)}</summary>${pre(value)}</details>`;

  // Only change whitespace outside strings; keep numeric tokens at full precision.
  function formatJSON(value) {
    if (typeof value !== 'string') return pretty(value);
    try { JSON.parse(value); } catch { return value; }
    const tokens = value.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) || [];
    let text = '', depth = 0;
    const newline = () => '\n' + '  '.repeat(depth);
    tokens.forEach((token, index) => {
      if (token === '{' || token === '[') {
        text += token;
        depth++;
        if (tokens[index + 1] !== (token === '{' ? '}' : ']')) text += newline();
      } else if (token === '}' || token === ']') {
        depth--;
        if (tokens[index - 1] !== (token === '}' ? '{' : '[')) text += newline();
        text += token;
      } else if (token === ',') text += ',' + newline();
      else if (token === ':') text += ': ';
      else text += token;
    });
    return text;
  }

  function tabContent(node, result = {}, run = {}, tab) {
    if (!node) return note('В запуске нет блоков.');
    if (tab === 'input') {
      if (node.type === 'text') return pre(node.text ?? '');
      let content;
      if (result.inputJsonText != null || result.inputJson != null) content = pre(formatJSON(result.inputJsonText ?? result.inputJson));
      else if (Object.keys(result.inputs || {}).length || result.prompt) content = pre(result.inputs || {});
      else content = note('Блок ещё не получил входные данные.');
      if (result.prompt) content += details('Промпт', result.prompt);
      if (result.command) content += details('Скрипт', result.command);
      if (run.projectContext) content += details('Контекст проекта · сохранённая версия', run.projectContext);
      if (result.preparedRequestsText != null || result.preparedRequests?.length) content += details('Запросы исполнителю', formatJSON(result.preparedRequestsText ?? result.preparedRequests));
      else if (result.preparedRequestText != null || result.preparedRequest) content += details('Запрос исполнителю', formatJSON(result.preparedRequestText ?? result.preparedRequest));
      if (result.inputFingerprint) content += details('Fingerprint входа',result.inputFingerprint);
      return content + details('Контекст запуска', {id:run.id, ...run.context});
    }
    if (tab === 'output') {
      let content = Object.keys(result.outputs || {}).length ? pre(result.outputs) : note('Результатов пока нет.');
      if (result.artifactVersions?.length) content += details('Версии артефактов',result.artifactVersions);
      if (result.inheritedFrom) content += details('Результат из запуска',result.inheritedFrom);
      if (run.controlOutcomes?.length) content += details('Управление запуском',run.controlOutcomes);
      if (result.diff) content += details('Изменения блока', result.diff);
      if (run.diff) content += details('Итоговый diff запуска', run.diff);
      if (result.branch) content = note(`Выбран выход ${result.branch}.`) + content;
      if (result.skipReason === 'branch') content = note('Ветка не выбрана условием; блок не выполнялся.') + content;
      return content;
    }
    if (tab === 'logs') {
      const live = ['waiting', 'running'].includes(result.status);
      const stdout = node.type === 'cmd' && !live ? result.stdout ?? '' : result.logs ?? '';
      let content = stdout ? pre(stdout) : note(node.type === 'cmd' && !live ? 'stdout пуст.' : 'Вывода пока нет.');
      if (node.type === 'cmd' && result.stderr) content += details('stderr', result.stderr);
      return content;
    }
    return '';
  }

  function clampHeight(height, parentHeight) {
    const max = Math.max(1, parentHeight - 36);
    return Math.max(Math.min(180, max), Math.min(max, height));
  }

  function create(element, {statusChip, statusNames, formatTime, onClose, onCancel, onSelect, onPause, onContinue}) {
    let run = null, nodeId = '', tab = 'output', attempt = null, preferredHeight = null, resize = null;
    element.innerHTML = `<div class="run-resize" role="separator" aria-orientation="horizontal" aria-label="Высота панели результатов" aria-controls="run-drawer" tabindex="0" title="Потяните для изменения высоты; двойной щелчок — сброс"></div><div class="run-header"></div><div class="run-body"><div class="run-steps" aria-label="Блоки запуска"></div><div class="run-detail"><div class="run-tabs" role="tablist" aria-label="Данные блока">${tabs.map(key => `<button class="run-tab" id="run-tab-${key}" role="tab" data-run-tab="${key}" aria-controls="run-data-panel">${labels[key]}</button>`).join('')}</div><div class="run-output" id="run-data-panel" role="tabpanel" tabindex="0"></div></div></div>`;
    const header = element.querySelector('.run-header');
    const steps = element.querySelector('.run-steps');
    const output = element.querySelector('.run-output');
    const handle = element.querySelector('.run-resize');
    const tabButtons = [...element.querySelectorAll('[data-run-tab]')];
    const replaceHTML = (target, html) => { if (target.innerHTML !== html) target.innerHTML = html; };

    function applyHeight() {
      const parentHeight = element.parentElement.clientHeight;
      if (!parentHeight || element.hidden) return;
      if (preferredHeight != null) element.style.height = `${clampHeight(preferredHeight, parentHeight)}px`;
      handle.setAttribute('aria-valuemin', String(Math.min(180, Math.max(1, parentHeight - 36))));
      handle.setAttribute('aria-valuemax', String(Math.max(1, parentHeight - 36)));
      handle.setAttribute('aria-valuenow', String(Math.round(element.getBoundingClientRect().height)));
    }

    function render(resetScroll = false) {
      if (!run) return;
      const node = run.snapshot.nodes.find(item => item.id === nodeId);
      const current = run.nodes?.[nodeId] || {};
      const attempts = run.attempts?.[nodeId] || [];
      const archived = attempt == null ? null : attempts.find(item => item.iteration === attempt);
      if (attempt != null && !archived) attempt = null;
      const result = archived || current;
      const previousScroll = resetScroll ? 0 : output.scrollTop;
      const stepsScroll = steps.scrollTop;
      const focusedNode = element.ownerDocument?.activeElement?.dataset?.runNode;
      replaceHTML(header, `${statusChip(run.status)}<strong>${escape(run.pipelineName)}</strong><span class="run-note">${escape(formatTime(run.createdAt))}</span>${['waiting','running'].includes(run.status) && onPause ? '<button class="button secondary" data-run-pause>Пауза</button>' : ''}${['waiting','running','pausing','paused'].includes(run.status) ? '<button class="button secondary" data-run-cancel>Стоп</button>' : ''}${onContinue && !['waiting','running','pausing'].includes(run.status) && (result.inputCheckpointId || run.checkpointId) ? '<button class="button secondary" data-run-continue>Продолжить отсюда</button>' : ''}<button class="icon-button" data-run-close aria-label="Скрыть результаты запуска">×</button>`);
      replaceHTML(steps, run.snapshot.nodes.map(item => {
        const state = run.nodes?.[item.id]?.status || 'waiting';
        const kind = Object.hasOwn(statusNames, state) ? state : 'waiting';
        return `<button class="run-step ${kind}${item.id === nodeId ? ' active' : ''}" data-run-node="${escape(item.id)}" aria-pressed="${item.id === nodeId}"><span>${escape(item.name)}<small>${escape(statusNames[state] || 'Ожидание')}</small></span></button>`;
      }).join(''));
      steps.scrollTop = stepsScroll;
      if (focusedNode) [...steps.querySelectorAll('[data-run-node]')].find(button => button.dataset.runNode === focusedNode)?.focus({preventScroll:true});
      for (const button of tabButtons) {
        const active = button.dataset.runTab === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
      }
      output.setAttribute('aria-labelledby', `run-tab-${tab}`);
      const error = result.error || (!archived ? run.error : '');
      const usageLimit = run.controlOutcomes?.some(outcome => outcome.kind === 'chatgpt_usage_limit' && outcome.nodeId === nodeId && outcome.attemptId === result.attemptId);
      const usageLink = usageLimit ? '<a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">Проверить лимиты ChatGPT</a>' : '';
      const attemptPicker = current.iteration || attempts.length ? `<label class="run-attempt">Попытка<select class="select-input" data-run-attempt aria-label="Попытка блока">${attempts.map(item => `<option value="${escape(item.iteration)}" ${attempt === item.iteration ? 'selected' : ''}>${escape(item.iteration)} · ${escape(statusNames[item.status] || item.status)}</option>`).join('')}<option value="current" ${attempt == null ? 'selected' : ''}>${escape(current.iteration || run.iteration || 1)} · текущая</option></select></label>` : '';
      const meta = node ? `<div class="run-node-meta"><strong>${escape(node.name)}</strong><span>${escape(statusNames[result.status] || 'Ожидание')}${result.iteration ? ` · попытка ${escape(result.iteration)}` : ''}${result.exitCode != null ? ` · exit ${escape(result.exitCode)}` : ''}</span></div>` : '';
      replaceHTML(output, attemptPicker + meta + (error ? `<p class="form-error">${escape(error)}</p>` : '') + usageLink + tabContent(node, result, archived ? {...run,diff:''} : run, tab));
      output.scrollTop = previousScroll;
      applyHeight();
    }

    function selectNode(id) {
      if (!run?.snapshot.nodes.some(node => node.id === id)) return;
      const changed = id !== nodeId;
      nodeId = id;
      if (changed) attempt = null;
      render(changed);
      onSelect?.(id);
    }
    function selectTab(next) {
      if (!tabs.includes(next)) return;
      const changed = next !== tab;
      tab = next;
      render(changed);
    }
    element.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.runNode != null) selectNode(button.dataset.runNode);
      else if (button.dataset.runTab) selectTab(button.dataset.runTab);
      else if (button.hasAttribute('data-run-close')) { element.hidden = true; onClose?.(); }
      else if (button.hasAttribute('data-run-cancel')) onCancel?.(run.id);
      else if (button.hasAttribute('data-run-pause')) onPause?.(run.id);
      else if (button.hasAttribute('data-run-continue')) onContinue?.(run,nodeId,attempt == null ? run.nodes?.[nodeId] : run.attempts?.[nodeId]?.find(item=>item.iteration===attempt));
    };
    element.onchange = event => {
      if (!event.target.hasAttribute('data-run-attempt')) return;
      const next = event.target.value === 'current' ? null : Number(event.target.value);
      if (next != null && !run?.attempts?.[nodeId]?.some(item => item.iteration === next)) return;
      attempt = next;
      render(true);
    };
    element.onkeydown = event => {
      const button = event.target.closest('[data-run-tab]');
      if (!button || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const index = tabs.indexOf(button.dataset.runTab);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      selectTab(tabs[next]);
      tabButtons[next].focus();
    };
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      resize = {pointerId:event.pointerId, y:event.clientY, height:element.getBoundingClientRect().height};
      handle.setPointerCapture(event.pointerId);
      element.classList.add('resizing');
    };
    handle.onpointermove = event => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      preferredHeight = clampHeight(resize.height + resize.y - event.clientY, element.parentElement.clientHeight);
      applyHeight();
    };
    const stopResize = event => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      resize = null;
      element.classList.remove('resizing');
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };
    handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = stopResize;
    handle.onkeydown = event => {
      if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const height = element.getBoundingClientRect().height;
      preferredHeight = clampHeight(event.key === 'Home' ? 0 : event.key === 'End' ? Infinity : height + (event.key === 'ArrowUp' ? 24 : -24), element.parentElement.clientHeight);
      applyHeight();
    };
    handle.ondblclick = () => { preferredHeight = null; element.style.height = ''; applyHeight(); };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(applyHeight).observe(element.parentElement);

    return {
      update(next, visible = true) {
        const changedRun = run?.id !== next.id;
        run = next;
        const changedNode = changedRun || !run.snapshot.nodes.some(node => node.id === nodeId);
        if (changedNode) { nodeId = run.snapshot.nodes[0]?.id || ''; attempt = null; }
        if (changedRun) tab = 'output';
        element.hidden = !visible;
        render(changedNode);
        if (changedNode) onSelect?.(nodeId);
      },
      selectNode,
      get nodeId() { return nodeId; },
      get tab() { return tab; },
      get attempt() { return attempt; }
    };
  }
  return {create, tabContent, clampHeight};
})();

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const clone = value => JSON.parse(JSON.stringify(value));
const uid = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const activeStatus = status => ['waiting', 'running', 'pausing'].includes(status);
const statusNames = {pausing:'Приостановка',paused:'Пауза',waiting:'Ожидание',running:'Выполняется',success:'Успешно',error:'Ошибка',cancelled:'Отменён',skipped:'Пропущен',interrupted:'Прерван'};
const stageTemplates = {
  develop:{name:'Разработка',icon:'code',color:'#b78b5d',bg:'#fcf5ec',border:'#f0e3d0',summary:'Реализация задачи и подготовка изменений',output:'changes',prompt:'Изучи {{context}}. Реализуй задачу, следуя правилам проекта. Верни описание решения и изменённых файлов.'},
  review:{name:'Ревью',icon:'review',color:'#9580b6',bg:'#f6f1fb',border:'#e8def2',summary:'Проверка кода, архитектуры и качества',output:'review',prompt:'Проверь код и {{context}}. Оцени корректность и архитектуру. Верни замечания с приоритетами и итоговый вердикт.'},
  test:{name:'Тестирование',icon:'test',color:'#7399b4',bg:'#eef6fa',border:'#d9e9f1',summary:'Проверка сценариев и запуск тестов',output:'tests',prompt:'Изучи {{context}}. Запусти подходящие тесты. Верни команды, результаты и обнаруженные проблемы.'},
  publish:{name:'Публикация',icon:'publish',color:'#6d9b7c',bg:'#f0f7f2',border:'#dfece2',summary:'Локальное описание PR и релизные заметки',output:'release',prompt:'На основе {{context}} подготовь локальный пакет: описание PR, релизные заметки и отчёт о фактически выполненных проверках. Верни материалы текстом. Не выполняй push, создание или изменение PR, merge, выпуск релиза или другие удалённые изменения.'},
  prompt:{name:'Свой промпт',icon:'spark',color:'#7a8f87',bg:'#f2f6f4',border:'#e0e8e3',summary:'Свой этап с инструкциями для исполнителя',output:'result',prompt:'Изучи {{context}} и опиши задачу этого этапа.'}
};
const types = {
  ai:{name:'AI',icon:'spark',color:'#9580b6',bg:'#f6f1fb',border:'#e8def2',summary:'Модель выполняет инструкции с JSON-входом',prompt:'Выполни задачу, используя JSON-вход. Верни результат.'},
  cmd:{name:'CMD',icon:'terminal',color:'#7399b4',bg:'#eef6fa',border:'#d9e9f1',summary:'Bash-скрипт получает JSON через stdin'},
  condition:{name:'Условие',icon:'link',color:'#b18a52',bg:'#fbf6ec',border:'#ecdfc4',summary:'result: true → yes · false → no'},
  text:{name:'Text',icon:'file',color:'#6d9b7c',bg:'#f0f7f2',border:'#dfece2',summary:'Передаёт заданный текст следующему блоку'}
};
let repositories = [], pipelines = [], runs = [], executors = [];
let publication = {enabled:false,detail:'Действия этапа «Публикация» ещё не настроены.'};
let activeId = '', selected = null, snapshotRun = null, view = 'editor';
let dirty = new Set(), revisions = new Map(), saved = new Set();
let contextData = {branches:[],pullRequests:[],prError:''}, contextLoading = false, contextVersion = 0;
let contextSelection = {repositoryId:'',branch:'',pr:''}, drawerVisible = false;
let busy = false, ready = false, pan = {x:0,y:0}, zoom = 1, pendingConnection = null, drag = null;
let connectionPointer = null, pendingBranch = '';
let toastTimer, lastFocus, pollTimer, polling = false, suppressClick = false, historyError = '';
let settingsSession = null;
let runDrawer = null;
let templateManager = null;
const draft = () => pipelines.find(item => item.id === activeId);
const graph = () => snapshotRun?.snapshot || draft();
const nodeById = id => graph()?.nodes.find(node => node.id === id);
const readonly = () => !!snapshotRun;
const editable = () => ready && !readonly() && !busy;
const typeOf = node => types[FlowlineGraph.executionType(node)] || {...types.ai,name:'Неизвестный тип',summary:`Неизвестный тип: ${node.type}`};
const nodeStyle = type => `--node-color:${type.color};--node-bg:${type.bg};--node-border:${type.border}`;
const statusIcon = status => status === 'success' ? 'check' : ['cancelled','error','interrupted','skipped'].includes(status) ? 'stop' : 'clock';
const statusClass = status => Object.hasOwn(statusNames,status) ? status : 'waiting';
const statusChip = status => `<span class="status-chip ${statusClass(status)}">${icon(statusIcon(status))}${escapeHTML(statusNames[status] || status)}</span>`;
const formatTime = value => value ? new Date(value).toLocaleString('ru-RU', {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—';
const pretty = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

async function api(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`/api${path}`, {...options, signal:controller.signal, headers:{Accept:'application/json', ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.method && options.method !== 'GET' ? {'X-Flowline-Request':'1'} : {}), ...options.headers}});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error([data.error || `Ошибка HTTP ${response.status}`, ...(data.details || [])].join('\n'));
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Сервер не ответил за 30 секунд. Проверьте соединение и повторите действие.');
    if (error instanceof TypeError) throw new Error('Нет соединения с локальным сервером. Проверьте, что Flowline запущен.');
    throw error;
  } finally { clearTimeout(timeout); }
}
function showError(error) {
  $('#app-error').textContent = error.message || String(error);
  $('#app-error').hidden = false;
}
function clearError() { $('#app-error').hidden = true; }
function toast(message) {
  clearTimeout(toastTimer);
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => $('#toast').hidden = true, 4500);
}
function action(handler) { return async (...args) => { try { clearError(); await handler(...args); } catch (error) { showError(error); } }; }
function markDirty() {
  if (readonly()) return;
  dirty.add(activeId);
  revisions.set(activeId, (revisions.get(activeId) || 0) + 1);
  renderHeader();
}
function setBusy(value) {
  busy = value;
  renderHeader();
  $$('#inspector input,#inspector textarea,#inspector select,#inspector button:not(#close-inspector)').forEach(element => element.disabled = value || readonly());
  if (!value && !readonly()) {
    const model = $('#node-chatgpt-model');
    if (model) model.disabled = model.dataset.loaded !== 'true';
    if ($('#add-document-input')) $('#add-document-input').disabled = !$('#document-source').value;
    if ($('#add-input')) $('#add-input').disabled = !FlowlineGraph.availableSources(graph(),nodeById(selected)).length;
  }
  $('#repo-select').disabled = value || readonly() || !repositories.length;
  $('#branch-select').disabled = value || readonly() || contextLoading || !contextData.branches.length;
  $('#pr-select').disabled = value || readonly() || contextLoading || !contextData.pullRequests.length;
  $('#add-repository').disabled = value || readonly();
  $('#empty-repository').disabled = value || readonly() || !ready;
  $('#refresh-context').disabled = value || readonly() || contextLoading;
}
function makePipeline(name = 'Новый пайплайн') {
  return {id:uid('pipeline'),name,description:'',nodes:[],edges:[],viewport:{x:0,y:0,zoom:1}};
}
function makeNode(type, x, y) {
  const item = stageTemplates[type] || types[type], execution = ['cmd','text','condition'].includes(type) ? type : 'ai';
  const outputs = FlowlineGraph.defaultOutputs(execution, () => uid('output'));
  if (item.output) outputs[0].name = item.output;
  if (execution === 'condition') return {id:uid('node'),type:'condition',name:item.name,inputJson:'{\n  "result": true\n}',maxIterations:3,x,y,inputs:{},outputs};
  if (execution === 'text') return {id:uid('node'),type:'text',name:item.name,text:'',x,y,inputs:{},outputs};
  return {id:uid('node'),type:execution,name:item.name,executor:execution === 'cmd' ? '' : executors.find(executor => executor.available)?.id || executors[0]?.id || '',prompt:item.prompt || '',command:execution === 'cmd' ? 'input=$(cat)\nprintf \'%s\\n\' "$input"' : '',inputJson:'{}',x,y,inputs:{},outputs};
}
function renderSidebar() {
  $('#pipeline-count').textContent = pipelines.length;
  $('#pipeline-list').innerHTML = pipelines.map(item => `<button class="pipeline-item ${!readonly() && item.id === activeId ? 'active' : ''}" data-pipeline="${escapeHTML(item.id)}" title="${escapeHTML(item.name)}"><span class="pipeline-mark"></span><span>${escapeHTML(item.name)}${dirty.has(item.id) ? ' ·' : ''}</span></button>`).join('');
}
function renderHeader() {
  const pipeline = graph();
  if (!pipeline) return;
  $('#pipeline-title').textContent = pipeline.name;
  const description = pipeline.description === 'Ваш сценарий работы с кодом.' ? '' : pipeline.description || '';
  $('#pipeline-description').textContent = readonly() ? `Снимок запуска · ${formatTime(snapshotRun.createdAt)}` : description;
  $('#pipeline-description').hidden = !$('#pipeline-description').textContent;
  $('#save-state').textContent = readonly() ? 'Неизменяемый снимок' : dirty.has(activeId) ? 'Есть изменения' : saved.has(activeId) ? 'Сохранено' : 'Не сохранён';
  $('#node-count').textContent = `${pipeline.nodes.length} блоков`;
  $('#edge-count').textContent = `${pipeline.edges.length} связей${pipeline.loop || pipeline.edges.some(edge => edge.loop) ? ' · цикл' : ''}`;
  $('#run-count').textContent = runs.length;
  $('#rename-pipeline').hidden = readonly();
  $('#save-button').disabled = !editable();
  $('#save-button').hidden = readonly();
  $('#return-editor').hidden = !readonly();
  $('#add-block').disabled = !editable();
  $('#empty-add').disabled = !editable();
  $('#new-pipeline').disabled = !ready || busy;
  $('#run-button').disabled = !ready || busy || (readonly() ? !activeStatus(snapshotRun.status) : contextLoading || !$('#repo-select').value || !$('#branch-select').value || !pipeline.nodes.length || !!contextMismatch());
  $('#run-button').innerHTML = readonly() ? `${icon('stop')}Остановить` : `${icon('play')}Запустить`;
  $('#run-button').hidden = readonly() && !activeStatus(snapshotRun.status);
  $('#canvas-hint').textContent = pendingConnection ? 'Выберите вход другого блока · Esc — отмена' : '';
  $('#canvas-hint').hidden = !pendingConnection;
  $('#canvas-hint').classList.toggle('connecting', !!pendingConnection);
  $('#editor-view').classList.toggle('snapshot-mode', readonly());
}
function contextMismatch() {
  const pr = contextData.pullRequests.find(item => String(item.number) === $('#pr-select').value);
  if (!pr) return '';
  const branch = contextData.branches.find(item => item.name === $('#branch-select').value);
  if (pr.head !== branch?.name) return `PR #${pr.number}: исходная ветка ${pr.head}, а выбрана ${branch?.name || 'другая ветка'}. Выберите соответствующую ветку.`;
  if (pr.headSha && branch.sha && pr.headSha !== branch.sha) return 'Локальная ветка и исходная ветка PR указывают на разные commit SHA. Синхронизируйте репозиторий и обновите контекст.';
  return '';
}
function showContextMessage(message, error = false) {
  $('#context-message').hidden = !message;
  $('#context-message').textContent = message;
  $('#context-message').classList.toggle('error', error);
}
function updateContextMessage() {
  const mismatch = contextMismatch();
  const pr = contextData.pullRequests.find(item => String(item.number) === $('#pr-select').value);
  if (mismatch) showContextMessage(mismatch, true);
  else if (contextData.prError) showContextMessage(contextData.prError, true);
  else if (pr) showContextMessage(`PR #${pr.number}: ${pr.head} → ${pr.base} · ${pr.title}`);
  else if (!repositories.length) showContextMessage('Добавьте локальный Git-репозиторий, чтобы выбрать ветку и начать запуск.');
  else if (!contextData.branches.length) showContextMessage('В репозитории нет доступных веток с коммитами.');
  else showContextMessage(contextData.pullRequests.length ? 'PR не выбран. Запуск будет использовать локальную ветку.' : 'Открытых PR нет. Можно запустить пайплайн на локальной ветке.');
  renderHeader();
}
function renderRepositorySelect(selectedId = $('#repo-select').value) {
  const empty = !repositories.length && !readonly();
  $('#repo-select').hidden = empty;
  $('#empty-repository').hidden = !empty;
  $('#empty-repository').disabled = !editable();
  $('#repository-label').htmlFor = empty ? 'empty-repository' : 'repo-select';
  $('#repo-select').innerHTML = repositories.length ? repositories.map(repo => `<option value="${escapeHTML(repo.id)}">${escapeHTML(repo.name)}</option>`).join('') : '<option value="">Нет репозиториев</option>';
  if (repositories.some(repo => repo.id === selectedId)) $('#repo-select').value = selectedId;
  $('#repo-select').disabled = readonly() || contextLoading || !repositories.length;
}
async function loadContext() {
  if (readonly()) return;
  const version = ++contextVersion;
  const repoId = $('#repo-select').value;
  const previousBranch = contextSelection.branch;
  const previousPR = contextSelection.pr;
  contextSelection.repositoryId = repoId;
  contextLoading = true;
  contextData = {branches:[],pullRequests:[],prError:''};
  $('#branch-select').innerHTML = '<option value="">Загрузка веток…</option>';
  $('#pr-select').innerHTML = '<option value="">Загрузка PR…</option>';
  $('#branch-select').disabled = $('#pr-select').disabled = true;
  $('#refresh-context').disabled = true;
  renderHeader();
  try {
    const data = repoId ? await api(`/repositories/${encodeURIComponent(repoId)}/context`) : {branches:[],pullRequests:[]};
    if (version !== contextVersion || readonly()) return;
    contextData = {branches:data.branches || [],pullRequests:data.pullRequests || [],prError:data.prError || ''};
    $('#branch-select').innerHTML = contextData.branches.length ? contextData.branches.map(branch => `<option value="${escapeHTML(branch.name)}">${escapeHTML(branch.name)}</option>`).join('') : '<option value="">Нет веток</option>';
    if (contextData.branches.some(branch => branch.name === previousBranch)) $('#branch-select').value = previousBranch;
    $('#pr-select').innerHTML = `<option value="">Без PR · локальная ветка</option>${contextData.pullRequests.map(pr => `<option value="${pr.number}">#${pr.number} · ${escapeHTML(pr.title)} (${escapeHTML(pr.head)} → ${escapeHTML(pr.base)})</option>`).join('')}`;
    if (contextData.pullRequests.some(pr => String(pr.number) === previousPR)) $('#pr-select').value = previousPR;
    $('#branch-select').disabled = !contextData.branches.length;
    $('#pr-select').disabled = !contextData.pullRequests.length;
    contextSelection = {repositoryId:repoId,branch:$('#branch-select').value,pr:$('#pr-select').value};
  } catch (error) {
    if (version !== contextVersion) return;
    $('#branch-select').innerHTML = '<option value="">Не удалось загрузить</option>';
    $('#pr-select').innerHTML = '<option value="">Нет доступа к PR</option>';
    contextData.prError = error.message;
  } finally {
    if (version === contextVersion) {
      contextLoading = false;
      $('#refresh-context').disabled = readonly();
      updateContextMessage();
    }
  }
}
function renderNodes() {
  const pipeline = graph();
  if (!pipeline) return;
  $('#nodes').innerHTML = pipeline.nodes.map(node => {
    const type = typeOf(node), result = snapshotRun?.nodes?.[node.id], status = result?.status;
    const incoming = pipeline.edges.filter(edge => !edge.loop && edge.to === node.id);
    const execution = FlowlineGraph.executionType(node);
    const executor = execution === 'ai' ? FlowlineExecutors.profile(node.executor, executors, snapshotRun) : null;
    const inputPort = execution === 'text' ? '' : `<button class="port port-in" data-port="in" data-node-id="${escapeHTML(node.id)}" aria-label="Вход блока ${escapeHTML(node.name)}" ${readonly() ? 'disabled' : ''}></button>`;
    const promptPort = execution === 'ai' ? `<button class="port port-prompt ${node.promptSource ? 'connected' : ''}" data-port="prompt" data-node-id="${escapeHTML(node.id)}" aria-label="Вход prompt блока ${escapeHTML(node.name)}" ${readonly() ? 'disabled' : ''}><span class="port-label">prompt</span></button>` : '';
    const outputPorts = (execution === 'condition' ? ['yes','no'] : ['out']).map(branch => `<button class="port port-out ${branch === 'out' ? '' : `port-${branch}`} ${pendingConnection === node.id && (branch === 'out' || pendingBranch === branch) ? 'pending' : ''}" data-port="${branch}" data-node-id="${escapeHTML(node.id)}" aria-label="Выход ${branch === 'out' ? '' : branch + ' '}блока ${escapeHTML(node.name)}" ${readonly() ? 'disabled' : ''}>${branch === 'out' ? '' : `<span class="branch-port-label">${branch}</span>`}</button>`).join('');
    return `<article class="node ${execution === 'condition' ? 'node-condition' : ''} ${(readonly() ? runDrawer?.nodeId : selected) === node.id ? 'selected' : ''} ${status ? statusClass(status) : ''}" data-node="${escapeHTML(node.id)}" style="left:${Number(node.x) || 0}px;top:${Number(node.y) || 0}px;${nodeStyle(type)}" aria-label="Блок ${escapeHTML(node.name)}" tabindex="0"><span class="node-status ${status ? statusClass(status) : ''}">${status ? `${icon(statusIcon(status))}${escapeHTML(statusNames[status] || status)}` : incoming.length ? '' : 'Вход в пайплайн'}</span>${inputPort}<div class="node-header"><span class="node-icon">${icon(type.icon)}</span><div class="node-heading"><h3>${escapeHTML(node.name)}</h3><span class="node-kind">${escapeHTML(type.name)}</span></div><button class="node-menu" aria-label="Настройки блока ${escapeHTML(node.name)}">···</button></div><p class="node-summary">${escapeHTML(execution === 'text' ? node.text || 'Введите текст' : type.summary)}</p><div class="node-divider"></div><div class="node-meta"><span class="model">${icon(execution === 'text' ? 'file' : 'terminal')}${escapeHTML(execution === 'condition' ? 'JSON · result' : execution === 'text' ? 'Текст' : execution === 'cmd' ? '/bin/bash' : executor?.name || node.executor || 'Не настроен')}</span><span>${execution === 'condition' ? escapeHTML(result?.branch || '') : execution === 'text' ? 'Значение' : execution === 'cmd' ? 'Скрипт' : executor?.kind === 'chatgpt' ? (node.chatgptMode === 'agent' ? 'Агент' : 'Модель') : 'Промпт'}</span></div><div class="node-footer"><span>${icon('file')}${incoming.length ? `${incoming.length} входов` : execution === 'text' ? 'Текст' : 'Контекст Git'}</span><span title="${escapeHTML((node.outputs || []).map(output => output.name).join(', '))}">${icon('box')}${escapeHTML(node.outputs?.[0]?.name || 'Нет выхода')}${node.outputs?.length > 1 ? ` +${node.outputs.length - 1}` : ''}</span></div>${outputPorts}${promptPort}</article>`;
  }).join('');
  $('#canvas-empty').hidden = !!pipeline.nodes.length;
  renderEdges(); renderMinimap();
}
function portPoint(node,port) {
  if (port === 'prompt') {
    const card = $$('[data-node]').find(item => item.dataset.node === node.id);
    return {x:node.x+118,y:node.y+(card?.offsetHeight || 210)};
  }
  return {x:node.x+(['out','yes','no'].includes(port) ? 236 : 0),y:node.y+(port === 'yes' ? 97 : port === 'no' ? 145 : 117)};
}
function promptPath(a,b) {
  if (b.x > a.x && a.y > b.y) {
    const bend = Math.min(160,Math.max(40,(b.x-a.x)/2));
    return `M ${a.x} ${a.y} C ${a.x+Math.min(bend,b.x-a.x)} ${a.y}, ${b.x} ${b.y+Math.min(bend,a.y-b.y)}, ${b.x} ${b.y}`;
  }
  const turnX = a.x + Math.min(45,Math.max(20,(b.x-118-a.x)/2));
  const below = Math.max(a.y+120,b.y+60);
  const middleX = (turnX+b.x)/2;
  return `M ${a.x} ${a.y} C ${turnX} ${a.y}, ${turnX} ${below}, ${middleX} ${below} C ${b.x} ${below}, ${b.x} ${below}, ${b.x} ${b.y}`;
}
function repeatBottom(from,to) {
  const cards = $$('[data-node]');
  const nodes = graph()?.nodes || [from,to];
  return Math.max(...nodes.map(node => node.y+(cards.find(card => card.dataset.node === node.id)?.offsetHeight || 210)))+70;
}
function edgePath(from, to, port = 'in', branch = '', repeat = false) {
  const a = portPoint(from,branch || 'out'), b = portPoint(to,port);
  if (repeat) {
    const bottom = repeatBottom(from,to);
    return `M ${a.x} ${a.y} C ${a.x+65} ${a.y}, ${a.x+65} ${bottom}, ${a.x} ${bottom} L ${b.x} ${bottom} C ${b.x-65} ${bottom}, ${b.x-65} ${b.y}, ${b.x} ${b.y}`;
  }
  if (port === 'prompt') return promptPath(a,b);
  if (b.x > a.x + 20) {
    const bend = Math.max(35,(b.x-a.x)/2);
    return `M ${a.x} ${a.y} C ${a.x+bend} ${a.y}, ${b.x-bend} ${b.y}, ${b.x} ${b.y}`;
  }
  const middle = a.y === b.y ? a.y-170 : (a.y+b.y)/2;
  return `M ${a.x} ${a.y} C ${a.x+85} ${a.y}, ${a.x+85} ${middle}, ${a.x+35} ${middle} L ${b.x-35} ${middle} C ${b.x-85} ${middle}, ${b.x-85} ${b.y}, ${b.x} ${b.y}`;
}
function renderEdges() {
  const pipeline = graph();
  $('#edges').innerHTML = '<defs><marker id="edge-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7" fill="none" stroke="#8aa995"/></marker><marker id="connection-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7" fill="none" stroke="#39775f"/></marker></defs>' + pipeline.edges.map(edge => {
    const from = nodeById(edge.from), to = nodeById(edge.to);
    if (!from || !to) return '';
    const port = to.promptSource?.nodeId === from.id ? 'prompt' : 'in';
    const chosen = !edge.branch || snapshotRun?.nodes?.[edge.from]?.branch === edge.branch;
    const path = edgePath(from,to,port,edge.branch,edge.loop), state = !chosen && snapshotRun ? 'inactive' : snapshotRun?.nodes?.[edge.to]?.status === 'running' ? 'running' : snapshotRun?.nodes?.[edge.from]?.status === 'success' ? 'complete' : '';
    const label = edge.branch ? `${edge.branch}${edge.loop ? ` · повтор, до ${from.maxIterations ?? 3} попыток` : ''}` : '';
    const start = portPoint(from,edge.branch || 'out');
    const labelX = edge.loop ? (start.x+to.x)/2 : start.x+24, labelY = edge.loop ? repeatBottom(from,to)+22 : start.y-12;
    return `<g><path class="edge-hit" data-from="${escapeHTML(edge.from)}" data-to="${escapeHTML(edge.to)}" data-branch="${escapeHTML(edge.branch || '')}" d="${path}" ${readonly() ? '' : 'tabindex="0" role="button"'} aria-label="Связь ${escapeHTML(from.name)} — ${escapeHTML(to.name)}${port === 'prompt' ? ' / prompt' : ''}${label ? ' / ' + escapeHTML(label) : ''}${readonly() ? '' : '. Удалить связь'}"><title>${readonly() ? 'Зависимость запуска' : 'Нажмите, чтобы удалить связь'}</title></path><path class="edge-line ${edge.loop ? 'loop-line' : ''} ${state}" d="${path}" marker-end="url(#edge-arrow)"/>${label ? `<text class="edge-label" x="${labelX}" y="${labelY}" text-anchor="${edge.loop ? 'middle' : 'start'}">${escapeHTML(label)}</text>` : ''}</g>`;
  }).join('') + (typeof FlowlineLoops !== 'undefined' ? FlowlineLoops.edge(pipeline,readonly()) : '') + '<path id="connection-preview" class="edge-line connection-preview" marker-end="url(#connection-arrow)" aria-hidden="true" hidden/>';
  renderConnectionPreview();
}
function renderConnectionPreview() {
  const preview = $('#connection-preview');
  if (!preview) return;
  const source = !readonly() && pendingConnection && nodeById(pendingConnection);
  preview.toggleAttribute('hidden', !source);
  if (!source) return;
  const start = portPoint(source,pendingBranch || 'out');
  const rect = $('#canvas').getBoundingClientRect();
  const target = connectionPointer?.targetId && nodeById(connectionPointer.targetId);
  if (target && pendingBranch && connectionPointer.port === 'in' && FlowlineGraph.hasCycle(graph().nodes,[...graph().edges,{from:source.id,to:target.id}])) {
    preview.setAttribute('d',edgePath(source,target,'in',pendingBranch,true));
    return;
  }
  const end = target ? portPoint(target,connectionPointer.port) : connectionPointer
    ? {x:(connectionPointer.x-rect.left-pan.x)/zoom,y:(connectionPointer.y-rect.top-pan.y)/zoom}
    : {x:start.x+55,y:start.y};
  const bend = Math.max(35,Math.abs(end.x-start.x)/2);
  preview.setAttribute('d',target && connectionPointer.port === 'prompt' ? promptPath(start,end) : `M ${start.x} ${start.y} C ${start.x+bend} ${start.y}, ${end.x-bend} ${end.y}, ${end.x} ${end.y}`);
}
function renderMinimap() {
  const nodes = graph().nodes;
  const maxX = Math.max(1200,...nodes.map(node => node.x+236)), maxY = Math.max(500,...nodes.map(node => node.y+240));
  $('#minimap').innerHTML = nodes.map(node => `<span class="mini-node" style="left:${10+node.x/maxX*108}px;top:${12+node.y/maxY*65}px;width:${236/maxX*108}px;height:${Math.min(24,240/maxY*65)}px"></span>`).join('');
}
function transformWorld(persist = false) {
  $('#world').style.transform = `translate(${pan.x}px,${pan.y}px) scale(${zoom})`;
  $('#zoom-reset').textContent = `${Math.round(zoom*100)}%`;
  $('#canvas').style.backgroundPosition = `${pan.x}px ${pan.y}px`;
  $('#canvas').style.backgroundSize = `${20*zoom}px ${20*zoom}px`;
  renderConnectionPreview();
  if (persist && !readonly() && draft()) { draft().viewport = {...pan,zoom}; markDirty(); }
}
function restoreViewport() {
  const viewport = graph()?.viewport;
  pan = {x:Number(viewport?.x) || 0,y:Number(viewport?.y) || 0};
  zoom = Math.min(2,Math.max(.25,Number(viewport?.zoom) || 1));
  transformWorld();
}
function fitCanvas(persist = true) {
  const nodes = graph()?.nodes || [], rect = $('#canvas').getBoundingClientRect();
  if (!nodes.length) { pan = {x:0,y:0}; zoom = 1; transformWorld(persist); return; }
  const minX = Math.min(...nodes.map(node => node.x)), maxX = Math.max(...nodes.map(node => node.x+236));
  const minY = Math.min(...nodes.map(node => node.y)), maxY = Math.max(...nodes.map(node => node.y+240));
  const width = Math.max(300,rect.width-(selected && rect.width>800 ? 360 : 0));
  zoom = Math.max(.25,Math.min(1,(width-60)/(maxX-minX),(rect.height-150)/(maxY-minY)));
  pan = {x:(width-(maxX-minX)*zoom)/2-minX*zoom,y:Math.max(95,(rect.height-(maxY-minY)*zoom)/2)-minY*zoom};
  transformWorld(persist);
}
function changeZoom(delta) {
  const rect = $('#canvas').getBoundingClientRect(), previous = zoom;
  zoom = Math.min(2,Math.max(.25,Math.round((zoom+delta)*100)/100));
  pan.x = rect.width/2-(rect.width/2-pan.x)*zoom/previous;
  pan.y = rect.height/2-(rect.height/2-pan.y)*zoom/previous;
  transformWorld(true);
}

let projectLibrary=null, continuationManager=null;
function getProjectLibrary() {
  if(!projectLibrary)projectLibrary=FlowlineProjectLibrary.create({element:$('#project-view'),api,getRepositories:()=>repositories,openModal,closeModal,modalHeader,getModal:()=>$('#modal')});
  return projectLibrary;
}
function getContinuation() {
  if(!continuationManager)continuationManager=FlowlineContinuation.create({api,openModal,closeModal,modalHeader,getModal:()=>$('#modal'),newID:uid,onCreated:run=>{runs=[run,...runs.filter(item=>item.id!==run.id)];showRun(run);schedulePoll(100);}});
  return continuationManager;
}

function renderAll() { renderSidebar(); renderHeader(); renderNodes(); renderInspector(); }
function setView(next) {
  if (next !== 'editor' && pendingConnection) {
    pendingConnection = null; connectionPointer = null; renderHeader(); renderNodes();
  }
  view = next;
  $('#editor-view').hidden = next !== 'editor';
  $('#history-view').hidden = next !== 'history';
  $('#templates-view').hidden = next !== 'templates';
  if ($('#project-view')) $('#project-view').hidden = next !== 'project';
  $('.main').classList.toggle('templates-mode',['templates','project'].includes(next));
  $$('[data-view]').forEach(button => { const active = button.dataset.view === next; button.classList.toggle('active',active); if (button.hasAttribute('role')) button.setAttribute('aria-selected',String(active)); });
  if (next === 'history') renderHistory();
  if (next === 'templates') getTemplateManager().load();
  if (next === 'project') getProjectLibrary().load(contextSelection.repositoryId);
}
function openPipeline(id) {
  if (busy) return;
  activeId = id; snapshotRun = null; selected = null; pendingConnection = null;
  $('#run-drawer').hidden = true;
  renderAll(); setView('editor'); restoreViewport(); renderRepositorySelect(contextSelection.repositoryId); loadContext();
  $('#add-repository').disabled = false;
}
function selectNode(id) {
  if (pendingConnection) return;
  if (readonly()) {
    drawerVisible = true;
    renderRunDrawer();
    runDrawer.selectNode(id);
    return;
  }
  selected = id; renderNodes(); renderInspector();
}
function resultSection(title, value, open = false) {
  return `<details class="result-section" ${open ? 'open' : ''}><summary>${escapeHTML(title)}</summary><pre>${escapeHTML(pretty(value ?? '—'))}</pre></details>`;
}
let inspectorSectionKey = '';
function assertValidEditorInputs(nodes = draft()?.nodes || []) {
  for (const node of nodes) {
    if (!node.chatgptModel && executors.some(item => item.id === node.executor && item.kind === 'chatgpt')) {
      throw new Error(`${node.name}: выберите модель ChatGPT.`);
    }
    if (typeof FlowlineNodeArtifacts === 'undefined') continue;
    const error = FlowlineNodeArtifacts.validationError(node);
    if (error) throw new Error(`${node.name}: исправьте JSON привязок документов. ${error}`);
  }
}
async function pickNodeDocument(node, callback, options) {
  const pipeline = draft(), repositoryId = contextSelection.repositoryId;
  const current = () => editable() && draft() === pipeline && selected === node.id && nodeById(node.id) === node && contextSelection.repositoryId === repositoryId;
  await getProjectLibrary().load(repositoryId);
  if (!current()) return;
  await getProjectLibrary().pickVersion(pin => {
    if (!current()) throw new Error('Выбранный блок изменился. Откройте выбор документа заново.');
    callback(pin);
  },options);
}
function artifactSourcesFor(node) {
  const predecessors = new Set(graph().edges.filter(edge => edge.to === node.id && !edge.loop).map(edge => edge.from));
  return graph().nodes.filter(source => predecessors.has(source.id)).flatMap(source => (source.artifactOutputs || []).map(output => ({nodeId:source.id,nodeName:source.name,declarationId:output.id,name:output.name,kind:output.kind})));
}
function renderInspector() {
  const node = nodeById(selected), panel = $('#inspector');
  if (!node) { panel.hidden = true; inspectorSectionKey = ''; return; }
  const type = typeOf(node), result = snapshotRun?.nodes?.[node.id];
  const sectionKey = `${activeId}:${node.id}:${readonly()}`;
  const sectionState = sectionKey === inspectorSectionKey ? new Map($$('[data-config-section]',panel).map(section => [section.dataset.configSection,section.open])) : new Map();
  inspectorSectionKey = sectionKey;
  const artifactSources = artifactSourcesFor(node);
  panel.hidden = false;
  panel.innerHTML = `<div class="panel-header"><span class="node-icon" style="${nodeStyle(type)}">${icon(type.icon)}</span><div><h2>${escapeHTML(node.name)}</h2><p>${readonly() ? 'Снимок блока · только чтение' : 'Настройки блока'}</p></div><button class="icon-button" id="close-inspector" aria-label="Закрыть настройки">${icon('close')}</button></div><div class="panel-body">${readonly() ? renderResult(node,result) : renderNodeForm(node)+(typeof FlowlineNodeArtifacts !== 'undefined' ? FlowlineNodeArtifacts.form(node,{sources:artifactSources}) : '')} </div><div class="panel-footer">${readonly() ? '<span>Конфигурация сохранена при запуске</span>' : `<button class="danger-button" id="delete-node">${icon('trash')}Удалить блок</button>${node.type === 'condition' ? '<span>Шаблоны условия пока недоступны</span>' : '<button class="button secondary" id="save-block-template" type="button" title="Сохранить блок как шаблон">В шаблоны</button>'}`}</div>`;
  $$('[data-config-section]',panel).forEach(section => {
    if (sectionState.has(section.dataset.configSection) && section.dataset.configError !== 'true') section.open = sectionState.get(section.dataset.configSection);
  });
  $('#close-inspector').onclick = closeInspector;
  if (readonly()) return;
  if (typeof FlowlineNodeArtifacts !== 'undefined') FlowlineNodeArtifacts.bind(panel,node,{sources:artifactSources,changed:markDirty,render:renderInspector,newID:uid,pickVersion:action((callback,options)=>pickNodeDocument(node,callback,options))});
  if ($('#save-block-template')) $('#save-block-template').onclick = action(() => { assertValidEditorInputs([node]); getTemplateManager().capture(node); });
  $('#node-name').oninput = event => { node.name = event.target.value; markDirty(); renderNodes(); $('.panel-header h2',panel).textContent = node.name; };
  if ($('#node-text')) $('#node-text').oninput = event => { node.text = event.target.value; markDirty(); renderNodes(); };
  if ($('#node-prompt')) $('#node-prompt').oninput = event => { node.prompt = event.target.value; markDirty(); };
  if ($('#disconnect-prompt')) $('#disconnect-prompt').onclick = () => removeEdge(node.promptSource.nodeId,node.id);
  if ($('#node-executor')) {
    const profile = () => executors.find(item => item.id === node.executor);
    const changed = () => { markDirty(); renderNodes(); };
    $('#node-executor').onchange = event => {
      node.executor = event.target.value;
      FlowlineChatGPT.selectProfile(node,profile());
      changed();
      renderInspector();
      $('#node-executor').focus();
    };
    if (profile()?.kind === 'chatgpt') FlowlineChatGPT.bindFields(panel,'node',node,profile(),api,changed);
  }
  if ($('#node-command')) $('#node-command').oninput = event => { node.command = event.target.value; markDirty(); };
  if ($('#node-input-json')) $('#node-input-json').oninput = () => {
    node.inputJson = $('#node-input-json').value;
    const error = node.type === 'condition' ? FlowlineGraph.conditionInputError(node.inputJson) : FlowlineGraph.jsonInputError(node.inputJson);
    $('#json-error').textContent = error;
    $('#json-error').hidden = !error;
    $('#node-input-json').setAttribute('aria-invalid', String(!!error));
    if (error) $$('[data-config-section]',panel).filter(section => ['inputs','condition-json'].includes(section.dataset.configSection)).forEach(section => { section.open = true; });
    markDirty();
  };
  if ($('#condition-source')) $('#condition-source').onchange = event => {
    node.inputJson = event.target.value ? `{{${event.target.value}}}` : '{\n  "result": true\n}';
    markDirty(); renderInspector();
  };
  if ($('#condition-limit')) $('#condition-limit').oninput = event => {
    node.maxIterations = Number(event.target.value);
    const invalid = !Number.isInteger(node.maxIterations) || node.maxIterations < 1 || node.maxIterations > 100;
    event.target.setAttribute('aria-invalid',String(invalid));
    $('#condition-limit-error').hidden = !invalid;
    markDirty(); renderEdges();
  };
  $$('[data-output-source]',panel).forEach(field => field.onchange = () => {
    node.outputs.find(output => output.id === field.dataset.outputSource).source = field.value;
    markDirty();
  });
  $$('[data-token]',panel).forEach(button => button.onclick = () => {
    const field = document.getElementById(button.dataset.target);
    const reference = field.id === 'node-input-json' ? FlowlineGraph.jsonReference(field.value, field.selectionStart, button.dataset.token) : `{{${button.dataset.token}}}`;
    field.setRangeText(reference,field.selectionStart,field.selectionEnd,'end');
    field.dispatchEvent(new Event('input')); field.focus();
  });
  $$('[data-output-name]',panel).forEach(field => field.onchange = action(async () => {
    if (!editable()) return;
    assertValidEditorInputs();
    const name = field.value.trim(), outputId = field.dataset.outputName;
    const before = clone(draft());
    setBusy(true);
    try {
      const updated = await api(`/pipelines/${encodeURIComponent(activeId)}/rename-output`, {method:'POST',body:JSON.stringify({pipeline:before,nodeId:node.id,outputId,name})});
      pipelines[pipelines.findIndex(item => item.id === activeId)] = updated;
      markDirty(); renderNodes(); renderInspector();
    } catch (error) { field.value = node.outputs.find(output => output.id === outputId).name; throw error; }
    finally { setBusy(false); }
  }));
  $$('[data-remove-output]',panel).forEach(button => button.onclick = () => {
    if (!editable()) return;
    node.outputs = node.outputs.filter(output => output.id !== button.dataset.removeOutput);
    markDirty(); renderNodes(); renderInspector();
  });
  if ($('#add-output')) $('#add-output').onclick = () => {
    if (!editable()) return;
    let name = 'result', index = 2;
    while (node.outputs.some(output => output.name === name)) name = `result_${index++}`;
    node.outputs.push({id:uid('output'),name,...(node.type === 'cmd' ? {source:'stdout'} : {})}); markDirty(); renderNodes(); renderInspector();
  };
  if ($('#add-input')) $('#add-input').onclick = () => {
    const alias = $('#input-alias').value.trim(), value = $('#input-source').value;
    if (!editable() || !value) return;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias) || FlowlineGraph.builtins.includes(alias)) { toast('Нужно имя из латинских букв, цифр и подчёркивания, не совпадающее с контекстом.'); return; }
    if (Object.hasOwn(node.inputs || {},alias)) { toast('Такой вход уже существует. Сначала удалите его.'); return; }
    const [nodeId,outputId] = JSON.parse(value);
    node.inputs = {...node.inputs,[alias]:{nodeId,outputId}};
    markDirty(); renderInspector();
  };
  $$('[data-remove-input]',panel).forEach(button => button.onclick = () => { if (!editable()) return; delete node.inputs[button.dataset.removeInput]; markDirty(); renderInspector(); });
  if(typeof FlowlineNodeArtifacts !== 'undefined') { const preview=document.createElement('button');preview.className='button secondary context-preview';preview.textContent='Посмотреть вход блока';preview.onclick=action(async()=>{assertValidEditorInputs();const data=await api(`/pipelines/${encodeURIComponent(activeId)}/preview-context`,{method:'POST',body:JSON.stringify({pipeline:draft(),repositoryId:contextSelection.repositoryId})});const detail=data.nodes?.find(item=>item.nodeId===node.id);openModal(`${modalHeader('Вход блока')}<pre class="artifact-content">${escapeHTML(JSON.stringify(detail || data,null,2))}</pre>`);});panel.querySelector('.panel-body').append(preview); }
  $('#delete-node').onclick = () => deleteNode(node.id);
  if (busy) $$('input,textarea,select,button:not(#close-inspector)',panel).forEach(element => element.disabled = true);
}
function configSection(key, title, summary, content, invalid = false) {
  return `<details class="config-section" data-config-section="${escapeHTML(key)}" ${invalid ? 'open data-config-error="true"' : ''}><summary><span>${escapeHTML(title)}</span><small>${invalid ? 'Проверьте настройки' : escapeHTML(summary)}</small></summary><div class="config-content">${content}</div></details>`;
}
function tokenLabel(token) {
  const labels = {context:'Контекст Git',repository:'Репозиторий',branch:'Ветка',commit:'Исходный commit',pull_request:'Pull request',loop_iteration:'Номер попытки',loop_feedback:'Замечания проверки'};
  if (labels[token]) return labels[token];
  const dot = token.indexOf('.');
  const source = dot > 0 ? graph().nodes.find(node => node.id === token.slice(0,dot)) : null;
  return source ? `${source.name} / ${token.slice(dot+1)}` : token;
}
function tokenButtons(tokens,target) {
  return configSection(`tokens-${target}`,'Вставить данные','',`<div class="token-list">${tokens.map(token => `<button type="button" class="context-token" data-target="${target}" data-token="${escapeHTML(token)}">${icon('box')}${escapeHTML(tokenLabel(token))}</button>`).join('')}</div>`);
}
function renderPromptField(node,tokens) {
  if (!node.promptSource) return `<div class="field"><label class="field-label" for="node-prompt">Инструкции</label><textarea class="input prompt-input" id="node-prompt" spellcheck="false">${escapeHTML(node.prompt)}</textarea>${tokenButtons(tokens,'node-prompt')}</div>`;
  const source = nodeById(node.promptSource.nodeId);
  const output = source?.outputs?.find(item => item.id === node.promptSource.outputId);
  return `<div class="field"><div class="field-label">Инструкции</div><div class="input-binding prompt-binding"><span>${source && output ? `${escapeHTML(source.name)} / ${escapeHTML(output.name)}` : 'Источник недоступен'}<small>из блока</small></span><button class="icon-button" id="disconnect-prompt" aria-label="Отключить вход prompt" title="Отключить">${icon('close')}</button></div></div>`;
}
function renderNodeForm(node) {
  const nameField = `<div class="field"><label class="field-label" for="node-name">Название</label><input class="input" id="node-name" maxlength="120" value="${escapeHTML(node.name)}"></div>`;
  if (node.type === 'text') {
    const outputFields = (node.outputs || []).map(output => `<label class="field-label">Имя результата</label><input class="input" data-output-name="${escapeHTML(output.id)}" aria-label="Имя результата" maxlength="80" value="${escapeHTML(output.name)}">`).join('');
    return `${nameField}<div class="field"><label class="field-label" for="node-text">Текст</label><textarea class="input prompt-input text-input" id="node-text" spellcheck="false">${escapeHTML(node.text || '')}</textarea></div>${configSection('outputs','Результат',node.outputs?.[0]?.name || 'Не настроен',outputFields,!node.outputs?.length)}`;
  }
  if (node.type === 'condition') return renderConditionForm(node);
  const sources = FlowlineGraph.availableSources(graph(),node), tokens = FlowlineGraph.availableTokens(graph(),node);
  const isCMD = node.type === 'cmd';
  const executorOptions = executors.map(executor => `<option value="${escapeHTML(executor.id)}" ${node.executor === executor.id ? 'selected' : ''}>${escapeHTML(executor.name)}${executor.available ? '' : ' · недоступен'}</option>`).join('');
  const executor = executors.find(item => item.id === node.executor);
  const unknownExecutor = node.executor && !executor;
  const executorError = executor?.kind === 'chatgpt' ? '' : unknownExecutor ? 'Этот профиль удалён или недоступен. Выберите существующего исполнителя.' : executor && !executor.available ? executor.detail || 'Исполнитель недоступен.' : '';
  const jsonError = FlowlineGraph.jsonInputError(node.inputJson ?? '{}');
  const settings = isCMD
    ? `<div class="field"><label class="field-label" for="node-command">Команды · Bash</label><textarea class="input prompt-input code-input" id="node-command" spellcheck="false">${escapeHTML(node.command || '')}</textarea></div>`
    : `<div class="field"><label class="field-label" for="node-executor">Исполнитель</label><select id="node-executor" class="select-input"><option value="" ${!node.executor ? 'selected' : ''}>Выберите исполнителя</option>${unknownExecutor ? `<option selected value="${escapeHTML(node.executor)}">${escapeHTML(node.executor)} · недоступен</option>` : ''}${executorOptions}</select>${executorError ? `<p class="form-error">${escapeHTML(executorError)}</p>` : ''}</div>${executor?.kind === 'chatgpt' ? FlowlineChatGPT.fields('node',node,executor) : ''}${renderPromptField(node,tokens)}`;
  const inputFields = `<div class="field"><label class="field-label" for="node-input-json">Данные · JSON${isCMD ? ' → stdin' : ''}</label><textarea class="input json-input code-input" id="node-input-json" spellcheck="false" aria-describedby="json-error" aria-invalid="${!!jsonError}">${escapeHTML(node.inputJson ?? '{}')}</textarea><p id="json-error" class="form-error" ${jsonError ? '' : 'hidden'}>${escapeHTML(jsonError)}</p>${tokenButtons(tokens,'node-input-json')}</div>`;
  const aliases = Object.entries(node.inputs || {});
  const missingAlias = aliases.some(([,source]) => !sources.some(item => item.nodeId === source.nodeId && item.outputId === source.outputId));
  const aliasFields = `${aliases.map(([alias,source]) => {
    const available = sources.find(item => item.nodeId === source.nodeId && item.outputId === source.outputId);
    return `<div class="input-binding"><span><strong>${escapeHTML(alias)}</strong><small>${available ? `${escapeHTML(available.nodeName)} / ${escapeHTML(available.name)}` : 'Источник недоступен — проверьте связи'}</small></span><button class="icon-button" data-remove-input="${escapeHTML(alias)}" aria-label="Удалить вход ${escapeHTML(alias)}">${icon('close')}</button></div>`;
  }).join('')}<div class="binding-editor"><label class="field-label" for="input-alias">Имя для ссылки</label><input class="input" id="input-alias" placeholder="Например, changes" aria-label="Имя входа"><label class="field-label" for="input-source">Результат блока</label><select class="select-input" id="input-source" aria-label="Источник входа"><option value="">Выберите результат</option>${sources.map(source => `<option value="${escapeHTML(JSON.stringify([source.nodeId,source.outputId]))}">${escapeHTML(source.nodeName)} / ${escapeHTML(source.name)}</option>`).join('')}</select><button class="button secondary" id="add-input" ${sources.length ? '' : 'disabled'}>${icon('plus')}Добавить вход</button></div>`;
  const inputSummary = node.inputJson && node.inputJson.trim() !== '{}' ? 'Свои данные' : sources.length ? 'Из связанных блоков' : 'Контекст проекта';
  const inputs = configSection('inputs','Данные для блока',inputSummary,inputFields+configSection('aliases','Ссылки на результаты',aliases.length ? `${aliases.length} настроено` : 'Необязательно',aliasFields,missingAlias),!!jsonError || missingAlias);
  const outputFields = `${(node.outputs || []).map(output => {
    const stream = output.source || output.name;
    const knownStream = ['stdout','stderr','exitCode'].includes(stream);
    return `<div class="output-row">${isCMD ? `<select class="select-input" data-output-source="${escapeHTML(output.id)}" aria-label="Источник результата">${!knownStream ? `<option selected value="${escapeHTML(stream)}">${escapeHTML(stream)} · недоступен</option>` : ''}${['stdout','stderr','exitCode'].map(source => `<option value="${source}" ${stream === source ? 'selected' : ''}>${source}</option>`).join('')}</select>` : ''}<input class="input" data-output-name="${escapeHTML(output.id)}" aria-label="Имя результата" value="${escapeHTML(output.name)}" maxlength="80"><button class="icon-button" data-remove-output="${escapeHTML(output.id)}" aria-label="Удалить результат ${escapeHTML(output.name)}">${icon('close')}</button></div>`;
  }).join('')}<button class="button secondary" id="add-output">${icon('plus')}Добавить результат</button>`;
  const outputs = node.outputs || [];
  const outputError = !outputs.length || outputs.some(output => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(output.name) || FlowlineGraph.builtins.includes(output.name) || outputs.filter(other => other.name === output.name).length > 1 || (isCMD && !['stdout','stderr','exitCode'].includes(output.source || output.name)));
  return `${nameField}${settings}${inputs}${configSection('outputs','Результаты',outputs.map(output => output.name).join(', ') || 'Не настроены',outputFields,outputError)}`;
}
function renderConditionForm(node) {
  const sources = FlowlineGraph.availableSources(graph(),node);
  const reference = FlowlineGraph.conditionReference(node.inputJson);
  const error = FlowlineGraph.conditionInputError(node.inputJson);
  const repeat = graph().edges.some(edge => edge.from === node.id && edge.loop);
  const known = sources.some(source => `${source.nodeId}.${source.name}` === reference);
  const input = `<label class="field-label" for="node-input-json">Значение · JSON</label><textarea class="input json-input code-input" id="node-input-json" spellcheck="false" aria-describedby="json-error" aria-invalid="${!!error}">${escapeHTML(node.inputJson || '')}</textarea><p id="json-error" class="form-error" ${error ? '' : 'hidden'}>${escapeHTML(error)}</p>`;
  return `<div class="field"><label class="field-label" for="node-name">Название</label><input class="input" id="node-name" maxlength="120" value="${escapeHTML(node.name)}"></div>
    <div class="field"><label class="field-label" for="condition-source">Что проверить</label><select class="select-input" id="condition-source"><option value="" ${!reference ? 'selected' : ''}>Задать значение вручную</option>${reference && !known ? `<option value="${escapeHTML(reference)}" selected>Источник недоступен</option>` : ''}${sources.map(source => `<option value="${escapeHTML(source.nodeId+'.'+source.name)}" ${reference === source.nodeId+'.'+source.name ? 'selected' : ''}>${escapeHTML(source.nodeName)} / ${escapeHTML(source.name)}</option>`).join('')}</select></div>
    ${reference ? configSection('condition-json','JSON условия',known ? 'Из блока' : 'Источник недоступен',input,!!error || !known) : `<div class="field">${input}</div>`}
    <div class="condition-outputs"><span>yes <small>Успех · true</small></span><span>no <small>Доработка · false</small></span></div>
    ${repeat ? `<div class="field"><label class="field-label" for="condition-limit">Лимит попыток</label><input class="input" id="condition-limit" type="number" min="1" max="100" step="1" value="${escapeHTML(node.maxIterations ?? 3)}"><p class="form-error" id="condition-limit-error" ${Number.isInteger(node.maxIterations) && node.maxIterations >= 1 && node.maxIterations <= 100 ? 'hidden' : ''}>Укажите целое число от 1 до 100.</p></div>` : ''}`;
}
function renderResult(node,result) {
  if (node.type === 'condition') return `${statusChip(result?.status || 'waiting')}${result?.branch ? `<p class="condition-decision">Выбран выход <strong>${escapeHTML(result.branch)}</strong></p>` : ''}${result?.skipReason === 'branch' ? '<p class="field-help">Ветка не выбрана условием.</p>' : ''}${result?.error ? `<p class="form-error">${escapeHTML(result.error)}</p>` : ''}${resultSection('Фактический JSON-вход',result?.inputJsonText ?? result?.inputJson ?? {},true)}${resultSection('Исходный JSON',node.inputJson || '')}${resultSection('Результаты',result?.outputs || {},true)}`;
  if (node.type === 'text') return `${statusChip(result?.status || 'waiting')}${result?.error ? `<p class="form-error">${escapeHTML(result.error)}</p>` : ''}${resultSection('Текст',node.text ?? '',true)}${resultSection('Результат',result?.outputs || {},true)}`;
  const isCMD = node.type === 'cmd';
  return `${statusChip(result?.status || 'waiting')}<p class="field-help node-id">ID: ${escapeHTML(node.id)}<br>${isCMD ? 'CMD · /bin/bash' : `AI · Исполнитель: ${escapeHTML(node.executor || '—')}${node.chatgptModel ? `<br>ChatGPT · ${node.chatgptMode === 'agent' ? 'Агент' : 'Модель'} · ${escapeHTML(node.chatgptModel)}` : ''}`}</p>${result?.error ? `<p class="form-error">${escapeHTML(result.error)}</p>` : ''}<p class="field-help">Начало: ${formatTime(result?.startedAt)}<br>Завершение: ${formatTime(result?.finishedAt)}<br>Код завершения: ${result?.exitCode ?? '—'}</p>${result?.inputJson ? resultSection('Фактический JSON-вход',result.inputJsonText ?? result.inputJson,true) : resultSection('Фактические входы',result?.inputs || {},true)}${resultSection('Исходный JSON',node.inputJson ?? (['ai','cmd'].includes(node.type) ? '{}' : 'Старый формат: только промпт'))}${resultSection('Результаты',result?.outputs || {},true)}${isCMD ? resultSection('Скрипт (буквальный код)',result?.command ?? node.command) + resultSection('stdout',result?.stdout || '') + resultSection('stderr',result?.stderr || '') + resultSection('Источники выходов',node.outputs || []) : resultSection('Промпт после подстановки',result?.prompt || '') + resultSection('Исходный промпт',node.prompt)}${resultSection('Логи и выполненные проверки',result?.logs || '')}${resultSection('Diff блока',result?.diff || '')}${resultSection('Рабочее дерево и commit',{worktree:result?.worktree || '',commit:result?.commit || ''})}`;
}
function closeInspector() { selected = null; $('#inspector').hidden = true; renderNodes(); }
function deleteNode(id) {
  if (!editable()) return;
  if (draft().loop && [draft().loop.startNodeId,draft().loop.endNodeId].includes(id)) delete draft().loop;
  draft().nodes = draft().nodes.filter(node => node.id !== id);
  draft().edges = draft().edges.filter(edge => edge.from !== id && edge.to !== id);
  for (const node of draft().nodes) if (node.promptSource?.nodeId === id) delete node.promptSource;
  selected = null; pendingConnection = null; markDirty(); renderAll();
  toast('Блок удалён. Проверьте промпты и входы зависимых блоков.');
}
function connect(from,to,port = 'in',outputId = '', branch = '') {
  if (!editable()) return;
  if (from === to) { toast('Нельзя связать блок с самим собой.'); return; }
  const source = nodeById(from), target = nodeById(to);
  if (!source || !target) return;
  if (FlowlineGraph.executionType(target) === 'text') { toast('Text-блок не принимает входящие связи.'); return; }
  if (source.type === 'condition') {
    if (!['yes','no'].includes(branch)) { toast('Выберите выход yes или no.'); return; }
    if (port === 'prompt') { toast('Выход условия подключается к обычному входу блока.'); return; }
  } else if (branch) return;
  const edge = {from,to,...(branch ? {branch} : {})};
  const existing = draft().edges.some(edge => edge.from === from && edge.to === to && (edge.branch || '') === branch);
  if (port !== 'prompt' && existing) { toast('Связь уже существует.'); return; }
  const edges = existing ? draft().edges : [...draft().edges,edge];
  if (FlowlineGraph.hasCycle(draft().nodes,edges)) {
    if (!branch) { toast('Для обратной связи используйте выход yes/no блока «Условие».'); return; }
    if (draft().loop) { toast('Удалите прежнюю настройку «Цикл» перед добавлением обратной связи условия.'); return; }
    if (draft().edges.some(item => item.from === from && item.loop)) { toast('У условия может быть только одна обратная связь.'); return; }
    edge.loop = true;
  }
  if (port === 'prompt') {
    if (FlowlineGraph.executionType(target) !== 'ai') { toast('Вход prompt доступен только у AI-блока.'); return; }
    if (target.promptSource) { toast('Вход prompt уже подключён. Сначала удалите его связь.'); return; }
    const outputs = source.outputs || [];
    if (!outputs.length) { toast('У исходного блока нет выходов.'); return; }
    if (!outputId && outputs.length > 1) {
      openModal(`${modalHeader('Результат для prompt')}${outputs.map(output => `<button class="palette-item" data-prompt-output="${escapeHTML(output.id)}"><strong>${escapeHTML(output.name)}</strong>${icon('link')}</button>`).join('')}`);
      $$('[data-prompt-output]',$('#modal')).forEach(button => button.onclick = () => { closeModal(); connect(from,to,'prompt',button.dataset.promptOutput); });
      return;
    }
    const output = outputId ? outputs.find(item => item.id === outputId) : outputs[0];
    if (!output) { toast('Выбранный результат больше не существует.'); return; }
    target.promptSource = {nodeId:from,outputId:output.id};
  }
  draft().edges = edges; pendingConnection = null; markDirty(); renderAll();
}
function removeEdge(from,to,branch = '') {
  if (!editable()) return;
  draft().edges = draft().edges.filter(edge => edge.from !== from || edge.to !== to || (edge.branch || '') !== branch);
  const target = nodeById(to);
  if (!branch && target?.promptSource?.nodeId === from) delete target.promptSource;
  markDirty(); renderAll();
}
function showLoopSettings() {
  if (!editable()) return;
  if (draft().edges.some(edge => edge.loop)) { toast('Цикл уже задан обратной связью условия. Лимит меняется в настройках этого блока.'); return; }
  if (typeof FlowlineLoops === 'undefined') throw new Error('Обновите backend и страницу, чтобы настроить цикл.');
  const pipeline = draft(), loop = clone(pipeline.loop || FlowlineLoops.defaults(pipeline));
  openModal(`${modalHeader('Цикл проверки')}<form id="loop-form">${FlowlineLoops.form(pipeline,loop)}<p class="form-error" id="loop-error" role="alert" hidden></p><div class="modal-actions">${pipeline.loop ? '<button type="button" class="danger-button" id="remove-loop">Удалить цикл</button>' : ''}<button type="button" class="button secondary" data-close-modal>Отмена</button><button class="button primary" type="submit">Применить</button></div></form>`);
  $('#loop-end').onchange = event => {
    $('#loop-verdict').innerHTML = FlowlineLoops.outputOptions(pipeline,event.target.value,'');
    $('#loop-feedback').innerHTML = FlowlineLoops.outputOptions(pipeline,event.target.value,'');
  };
  if ($('#remove-loop')) $('#remove-loop').onclick = () => { delete pipeline.loop; markDirty(); closeModal(); renderAll(); };
  $('#loop-form').onsubmit = event => {
    event.preventDefault();
    const configured = {startNodeId:$('#loop-start').value,endNodeId:$('#loop-end').value,verdictOutputId:$('#loop-verdict').value,feedbackOutputId:$('#loop-feedback').value,maxIterations:Number($('#loop-limit').value)};
    const issues = FlowlineLoops.validate(pipeline,configured);
    $('#loop-error').hidden = !issues.length; $('#loop-error').textContent = issues.join('\n');
    if (issues.length) return;
    pipeline.loop = configured; markDirty(); closeModal(); renderAll();
  };
}

function developmentModal(templatesOnly = false, name = '') {
  if (!ready || busy) return;
  if (typeof FlowlineDevelopment === 'undefined') throw new Error('Для готового сценария нужен обновлённый backend. Перезапустите Flowline.');
  const selectedExecutor = executors.find(item => item.id === 'codex' && item.available)?.id || executors.find(item => item.available)?.id || executors[0]?.id || '';
  openModal(`${modalHeader(templatesOnly ? 'Шаблоны разработки' : 'Разработка с проверкой')}<form id="development-form">${templatesOnly ? '<p class="modal-intro">Абстрактные роли «Разработчик» и «Тестировщик». Задача и замечания поступают через входы. Существующие шаблоны сохранят свои настройки.</p>' : `<div class="field"><label class="field-label" for="development-name">Название</label><input class="input" id="development-name" maxlength="120" required value="${escapeHTML(name || 'Разработка с проверкой')}"></div><div class="field"><label class="field-label" for="development-task">Задача · отдельный Text-блок</label><textarea class="input prompt-input" id="development-task" placeholder="Можно заполнить позже"></textarea></div>`}<div class="field"><label class="field-label" for="development-executor">Исполнитель для новых шаблонов</label><select class="select-input" id="development-executor" required><option value="">Выберите исполнителя</option>${executors.map(item => `<option value="${escapeHTML(item.id)}" ${item.id === selectedExecutor ? 'selected' : ''}>${escapeHTML(item.name)}${item.available ? '' : ' · недоступен'}</option>`).join('')}</select></div><div id="development-chatgpt"></div>${templatesOnly ? '' : '<div class="field"><label class="field-label" for="development-limit">Максимум попыток</label><input class="input" id="development-limit" type="number" min="1" max="10" value="3" required></div>'}<p class="form-error" id="development-error" role="alert" hidden></p><div class="modal-actions"><button type="button" class="button secondary" data-close-modal>Отмена</button><button type="submit" class="button primary">${templatesOnly ? 'Добавить шаблоны' : 'Создать пайплайн'}</button></div></form>`);
  const form = $('#development-form'), error = $('#development-error');
  let accountOptions = {};
  const renderAccountOptions = () => {
    const profile = executors.find(item => item.id === $('#development-executor').value);
    const container = $('#development-chatgpt');
    container.innerHTML = '';
    if (profile?.kind !== 'chatgpt') {
      accountOptions = {};
      return;
    }
    accountOptions.chatgptMode = 'agent';
    container.innerHTML = FlowlineChatGPT.fields('development',accountOptions,profile);
    FlowlineChatGPT.bindFields(container,'development',accountOptions,profile,api);
    $('#development-chatgpt-mode').disabled = true;
    $('#development-chatgpt-model').required = false;
  };
  $('#development-executor').onchange = renderAccountOptions;
  renderAccountOptions();
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const executorId = $('#development-executor').value;
    const options = templatesOnly ? null : {name:$('#development-name').value.trim(),task:$('#development-task').value,maxIterations:Number($('#development-limit').value)};
    error.hidden = true; setBusy(true);
    $$('input,textarea,select,button',$('#modal')).forEach(control => control.disabled = true);
    try {
      const existing = await api('/templates');
      const presets = FlowlineDevelopment.templates(executorId).map(preset => ({...preset,...accountOptions}));
      if (accountOptions.chatgptMode && !accountOptions.chatgptModel && presets.some(preset => !existing.some(item => item.id === preset.id))) throw new Error('Выберите модель ChatGPT.');
      const chosen = presets.map(preset => existing.find(item => item.id === preset.id) || preset);
      const pipeline = options ? FlowlineDevelopment.pipeline({...options,developer:chosen[0],tester:chosen[1]},uid) : null;
      for (const preset of presets) if (!existing.some(item => item.id === preset.id)) {
        existing.push(await api(`/templates/${encodeURIComponent(preset.id)}`,{method:'PUT',body:JSON.stringify(preset)}));
      }
      getTemplateManager().hydrate(existing);
      if (pipeline) {
        const stored = await api(`/pipelines/${encodeURIComponent(pipeline.id)}`,{method:'PUT',body:JSON.stringify(pipeline)});
        pipelines.push(stored); saved.add(stored.id);
        setBusy(false); closeModal(); openPipeline(stored.id); requestAnimationFrame(() => fitCanvas(false));
        toast('Пайплайн сохранён. Задача редактируется в Text-блоке.');
      } else { closeModal(); toast('Шаблоны «Разработчик» и «Тестировщик» готовы.'); }
    } catch (failure) {
      error.textContent = failure.message.includes('unknown field "loop"') ? 'Обновите и перезапустите backend: текущий сервер ещё не поддерживает циклы.' : failure.message;
      error.hidden = false;
    } finally {
      setBusy(false);
      if (!$('#modal-overlay').hidden) $$('input,textarea,select,button',form).forEach(control => control.disabled = control.id === 'development-chatgpt-mode');
    }
  };
}
function openModal(content) {
  continuationManager?.dismiss();
  settingsSession?.account?.stop();
  settingsSession = null;
  templateManager?.dismiss();
  $('#modal').classList.remove('settings-modal','template-modal');
  lastFocus = document.activeElement;
  $('#modal').innerHTML = content; $('#modal-overlay').hidden = false;
  $$('[data-close-modal]',$('#modal')).forEach(button => button.onclick = closeModal);
  requestAnimationFrame(() => $('#modal').querySelector('input,textarea,select,button')?.focus());
}
function closeModal() { continuationManager?.dismiss(); settingsSession?.account?.stop(); settingsSession = null; templateManager?.dismiss(); $('#modal-overlay').hidden = true; lastFocus?.focus?.(); }
function modalHeader(title) { return `<div class="modal-head"><h2 id="modal-title">${escapeHTML(title)}</h2><button class="icon-button" data-close-modal aria-label="Закрыть">${icon('close')}</button></div>`; }
function getTemplateManager() {
  if (typeof FlowlineTemplates === 'undefined') throw new Error('Перезапустите backend и обновите страницу, чтобы загрузить раздел «Шаблоны».');
  if (!templateManager) templateManager = FlowlineTemplates.create({
    element:$('#templates-view'),api,getExecutors:() => executors,newID:uid,
    openModal,closeModal,modalHeader,getModal:() => $('#modal'),icon,onSaved:toast,
    onDevelopment:() => developmentModal(true),
    onUse:template => {
      if (!ready || busy || !draft()) return;
      if (readonly()) openPipeline(activeId); else setView('editor');
      insertPaletteNode(null,template);
    }
  });
  return templateManager;
}
function insertPaletteNode(type, template = null) {
  if (!editable()) return;
  const rect = $('#canvas').getBoundingClientRect();
  const x = Math.max(20,Math.round(((rect.width-330)/2-pan.x)/zoom/10)*10);
  const y = Math.max(80,Math.round(((rect.height-240)/2-pan.y)/zoom/10)*10);
  const node = template ? FlowlineTemplates.instantiate(template,uid,x,y) : makeNode(type,x,y);
  if (!template) {
    let suffix = 2, base = node.outputs[0].name;
    while (node.type === 'ai' && draft().nodes.some(item => item.outputs.some(output => output.name === node.outputs[0].name))) node.outputs[0].name = `${base}_${suffix++}`;
  }
  draft().nodes.push(node); markDirty(); closeModal(); selectNode(node.id); renderHeader();
}
function showPalette() {
  if (!editable()) return;
  const templates = templateManager?.items || [];
  openModal(`${modalHeader('Добавить блок')}${Object.entries(types).map(([key,type]) => `<button class="palette-item" data-add-type="${key}"><span class="node-icon" style="${nodeStyle(type)}">${icon(type.icon)}</span><div><strong>${escapeHTML(type.name)}</strong><small>${escapeHTML(type.summary)}</small></div>${icon('plus')}</button>`).join('')}<div class="palette-section-heading"><span>Шаблоны</span><button class="icon-button" data-manage-templates title="Настроить шаблоны" aria-label="Настроить шаблоны">${icon('edit')}</button></div>${templates.map(template => `<button class="palette-item" data-add-template="${escapeHTML(template.id)}"><span class="node-icon">${icon(types[template.type]?.icon || 'spark')}</span><div><strong>${escapeHTML(template.name)}</strong><small>${escapeHTML(template.type.toUpperCase())}</small></div>${icon('plus')}</button>`).join('') || '<button class="button secondary" data-manage-templates>Создать шаблон</button>'}`);
  $$('[data-add-type]').forEach(button => button.onclick = () => insertPaletteNode(button.dataset.addType));
  $$('[data-add-template]').forEach(button => button.onclick = () => {
    const template = templates.find(item => item.id === button.dataset.addTemplate);
    if (template) insertPaletteNode(null,template);
  });
  $$('[data-manage-templates]').forEach(button => button.onclick = action(() => { closeModal(); setView('templates'); }));
}
function nameModal(isNew) {
  if (busy || (!isNew && readonly())) return;
  openModal(`${modalHeader(isNew ? 'Новый пайплайн' : 'Название пайплайна')}<form id="name-form"><label class="field-label" for="pipeline-name-input">Название</label><input class="input" id="pipeline-name-input" maxlength="120" required value="${isNew ? '' : escapeHTML(draft().name)}" placeholder="Например, Проверка изменений">${isNew ? `<label class="template-choice"><input type="checkbox" id="use-template"> Начать с графа «Разработка → Ревью → Тестирование${publication.enabled ? ' → Публикация' : ''}»</label><button class="button secondary development-choice" type="button" id="development-pipeline">${icon('history')}Разработка с проверкой · цикл</button>` : ''}<div class="modal-actions"><button class="button secondary" type="button" data-close-modal>Отмена</button><button class="button primary" type="submit">${isNew ? 'Создать' : 'Готово'}</button></div></form>`);
  if (isNew) $('#development-pipeline').onclick = action(() => developmentModal(false,$('#pipeline-name-input').value.trim()));
  $('#name-form').onsubmit = event => {
    event.preventDefault(); const name = $('#pipeline-name-input').value.trim(); if (!name) return;
    if (isNew) {
      const pipeline = makePipeline(name);
      if ($('#use-template').checked) {
        const stages = publication.enabled ? ['develop','review','test','publish'] : ['develop','review','test'];
        pipeline.nodes = stages.map((type,index) => makeNode(type,40+300*index,140));
        pipeline.edges = pipeline.nodes.slice(1).map((node,index) => ({from:pipeline.nodes[index].id,to:node.id}));
        pipeline.nodes[1].prompt = 'Проверь {{changes}}. Оцени корректность кода. Верни замечания и итоговый вердикт.';
        pipeline.nodes[2].prompt = 'Учти {{review}}. Запусти подходящие проверки кода. Верни команды и их реальные результаты.';
        if (pipeline.nodes[3]) pipeline.nodes[3].prompt = 'На основе {{tests}} и {{context}} подготовь локальное описание PR, релизные заметки и отчёт о выполненных проверках. Верни материалы текстом. Не выполняй push, создание или изменение PR, merge, выпуск релиза или другие удалённые изменения.';
      }
      pipelines.push(pipeline); dirty.add(pipeline.id); closeModal(); openPipeline(pipeline.id); requestAnimationFrame(() => fitCanvas(true));
    } else { draft().name = name; markDirty(); closeModal(); renderHeader(); renderSidebar(); }
  };
}
async function savePipeline(showToast = true) {
  if (readonly() || busy || !draft()) return false;
  assertValidEditorInputs();
  const current = clone(draft()), version = revisions.get(current.id) || 0;
  setBusy(true);
  try {
    const stored = await api(`/pipelines/${encodeURIComponent(current.id)}`,{method:'PUT',body:JSON.stringify(current)});
    saved.add(current.id);
    if ((revisions.get(current.id) || 0) === version) {
      pipelines[pipelines.findIndex(item => item.id === current.id)] = stored;
      dirty.delete(current.id);
      if (activeId === current.id && !readonly()) renderInspector();
    }
    if (showToast) toast('Пайплайн сохранён.');
    renderSidebar(); return true;
  } finally { setBusy(false); }
}
function addRepositoryModal() {
  if (!editable()) return;
  openModal(`${modalHeader('Добавить репозиторий')}<p class="modal-intro">Укажите абсолютный путь к локальному Git-репозиторию.</p><form id="repository-form"><label class="field-label" for="repository-path">Путь</label><input class="input" id="repository-path" required autocomplete="off" placeholder="/Users/you/projects/my-app"><p class="field-help">Запуски используют отдельные рабочие деревья. Текущая ветка и несохранённые изменения остаются на месте.</p><p class="form-error" id="repository-error" hidden></p><div class="modal-actions"><button type="button" class="button secondary" data-close-modal>Отмена</button><button class="button primary" id="submit-repository" type="submit">Добавить</button></div></form>`);
  $('#repository-form').onsubmit = async event => {
    event.preventDefault(); const path = $('#repository-path').value.trim(); if (!path) return;
    const button = $('#submit-repository'); button.disabled = true; button.textContent = 'Проверка…';
    try {
      const repository = await api('/repositories',{method:'POST',body:JSON.stringify({path})});
      if (!repositories.some(item => item.id === repository.id)) repositories.push(repository);
      contextSelection = {repositoryId:repository.id,branch:'',pr:''}; renderRepositorySelect(repository.id); closeModal(); await loadContext(); toast('Репозиторий добавлен.');
    } catch (error) { $('#repository-error').textContent = error.message; $('#repository-error').hidden = false; }
    finally { button.disabled = false; button.textContent = 'Добавить'; }
  };
}
async function startRun() {
  if (readonly()) { await cancelRun(snapshotRun.id); return; }
  if (!editable()) return;
  assertValidEditorInputs();
  const mismatch = contextMismatch(); if (mismatch) throw new Error(mismatch);
  const id = activeId;
  const request = {pipelineId:id,repositoryId:$('#repo-select').value,branch:$('#branch-select').value};
  if ($('#pr-select').value) request.prNumber = Number($('#pr-select').value);
  setBusy(true);
  try {
    const validation = await api(`/pipelines/${encodeURIComponent(id)}/validate`,{method:'POST',body:JSON.stringify(draft())});
    if (validation.errors?.length) throw new Error(`Пайплайн не готов к запуску:\n${validation.errors.join('\n')}`);
  } finally { setBusy(false); }
  if (!await savePipeline(false)) return;
  setBusy(true);
  try {
    const run = await api('/runs',{method:'POST',body:JSON.stringify(request)});
    runs = [run,...runs.filter(item => item.id !== run.id)];
    showRun(run); toast('Запуск создан. Статусы поступают от локального исполнителя.'); schedulePoll(100);
  } finally { setBusy(false); }
}
async function cancelRun(id) {
  if (busy) return;
  setBusy(true);
  try {
    const run = await api(`/runs/${encodeURIComponent(id)}/cancel`,{method:'POST',body:'{}'});
    runs = [run,...runs.filter(item => item.id !== id)];
    if (snapshotRun?.id === id) { snapshotRun = run; renderAll(); renderRunDrawer(); }
    toast('Остановка запрошена. Ожидаем завершения процессов запуска.'); schedulePoll(100);
  } finally { setBusy(false); }
}
function showRun(run) {
  snapshotRun = clone(run); selected = null; pendingConnection = null; drawerVisible = true; ++contextVersion;
  contextLoading = false;
  $('#repo-select').hidden = false;
  $('#empty-repository').hidden = true;
  $('#empty-repository').disabled = true;
  $('#repository-label').htmlFor = 'repo-select';
  $('#repo-select').innerHTML = `<option>${escapeHTML(run.context?.repository?.name || 'Репозиторий')}</option>`;
  $('#branch-select').innerHTML = `<option>${escapeHTML(run.context?.branch || '')}</option>`;
  const pr = run.context?.pr;
  $('#pr-select').innerHTML = `<option>${pr ? `#${pr.number} · ${escapeHTML(pr.head)} → ${escapeHTML(pr.base)}` : 'Без PR'}</option>`;
  $('#repo-select').disabled = $('#branch-select').disabled = $('#pr-select').disabled = $('#add-repository').disabled = $('#refresh-context').disabled = true;
  showContextMessage('');
  setView('editor'); renderAll(); restoreViewport(); renderRunDrawer();
}
let comparisonSelection=new Set();
function renderHistory() {
  $('#history-view').innerHTML = `<div class="history-heading"><div><h2>История запусков</h2><p>Снимки конфигурации, Git-контекст и результаты всех пайплайнов.</p></div><div class="heading-actions"><button class="button secondary" id="compare-history" ${comparisonSelection.size===2?'':'disabled'}>Сравнить</button><button class="button secondary" id="refresh-history">Обновить</button></div></div>${historyError ? `<p class="form-error">${escapeHTML(historyError)}</p>` : ''}${runs.length ? `<table class="history-table"><thead><tr><th>Сравнить</th><th>Пайплайн / запуск</th><th>Результат</th><th class="branch-column">Репозиторий / ветка / PR</th><th class="optional-column">Время</th><th></th></tr></thead><tbody>${[...runs].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).map(run => `<tr><td><input type="checkbox" data-compare-run="${escapeHTML(run.id)}" aria-label="Сравнить запуск ${escapeHTML(run.id)}" ${comparisonSelection.has(run.id)?'checked':''}></td><td>${escapeHTML(run.pipelineName)}<small>${escapeHTML(run.id)}</small>${run.parentRunId?`<small>Продолжение <button class="lineage-link" data-run-detail="${escapeHTML(run.parentRunId)}">${escapeHTML(run.parentRunId)}</button></small>`:''}</td><td>${statusChip(run.status)}</td><td class="branch-column">${escapeHTML(run.context?.repository?.name || '')}<small>${escapeHTML(run.context?.branch || '')}${run.context?.pr ? ` · PR #${run.context.pr.number}` : ' · без PR'}</small></td><td class="optional-column">${formatTime(run.createdAt)}<small>${run.finishedAt ? `Завершён ${formatTime(run.finishedAt)}` : 'Ожидает завершения'}</small></td><td><button class="button secondary" data-run-detail="${escapeHTML(run.id)}">Открыть</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-history">Запусков пока нет. Сохраните пайплайн, выберите репозиторий и запустите его.</div>'}`;
  $$('[data-run-detail]').forEach(button => button.onclick = action(async () => showRun(await api(`/runs/${encodeURIComponent(button.dataset.runDetail)}`))));
  $$('[data-compare-run]').forEach(field=>field.onchange=()=>{if(field.checked){if(comparisonSelection.size===2)comparisonSelection.delete(comparisonSelection.values().next().value);comparisonSelection.add(field.dataset.compareRun);}else comparisonSelection.delete(field.dataset.compareRun);renderHistory();});
  $('#compare-history').onclick=action(()=>getContinuation().compare(...comparisonSelection));
  $('#refresh-history').onclick = action(async () => { runs = await api('/runs?view=summary'); historyError = ''; renderHistory(); renderHeader(); });
}
function renderRunDrawer() {
  const drawer = $('#run-drawer');
  if (!snapshotRun) { drawer.hidden = true; return; }
  if (!runDrawer) runDrawer = FlowlineRunDrawer.create(drawer, {
    statusChip, statusNames, formatTime,
    onClose:() => { drawerVisible = false; },
    onCancel:id => action(() => cancelRun(id))(),
    onPause:id => action(async()=>{const run=await api(`/runs/${encodeURIComponent(id)}/pause`,{method:'POST',body:'{}'});if(snapshotRun?.id===id){snapshotRun=run;renderRunDrawer();renderHeader();}schedulePoll(100);})(),
    onContinue:(run,nodeId,attempt)=>action(()=>getContinuation().open(run,nodeId,attempt))(),
    onSelect:() => renderNodes()
  });
  runDrawer.update(snapshotRun, drawerVisible);
}
function schedulePoll(delay = 800) { clearTimeout(pollTimer); pollTimer = setTimeout(pollRuns,delay); }
async function pollRuns() {
  if (polling || !ready) { schedulePoll(); return; }
  polling = true;
  try {
    runs = await api('/runs?view=summary'); historyError = '';
    if (snapshotRun) {
      const latest = runs.find(run => run.id === snapshotRun.id);
      if (latest && (latest.revision !== snapshotRun.revision || latest.status !== snapshotRun.status || activeStatus(latest.status))) {
        const selectedRunId=snapshotRun.id;
        const detail=await api(`/runs/${encodeURIComponent(selectedRunId)}`);
        if(snapshotRun?.id!==selectedRunId)return;
        snapshotRun = detail; renderHeader(); renderNodes(); renderInspector(); renderRunDrawer();
      }
    }
    if (view === 'history') renderHistory();
    renderHeader();
  } catch (error) {
    historyError = error.message;
    if (snapshotRun && activeStatus(snapshotRun.status)) showError(error);
    if (view === 'history') renderHistory();
  } finally { polling = false; schedulePoll(runs.some(run => activeStatus(run.status)) ? 800 : 5000); }
}
async function showExecutorSettings() {
  openModal(`${modalHeader('Исполнители')}<p class="modal-intro">Загрузка локальных профилей…</p>`);
  $('#modal').classList.add('settings-modal');
  const session = {configs:[],infos:[],changed:new Set(),saving:false,loading:true};
  settingsSession = session;
  try {
    const data = await api('/executors');
    if (settingsSession !== session) return;
    session.loading = false;
    session.configs = FlowlineExecutors.payload(data.configs || []);
    session.infos = data.executors || [];
    executors = session.infos;
    session.account = createAccountPanel(session);
    renderExecutorSettings(session);
    session.account.request();
    renderNodes(); renderInspector();
  } catch (error) {
    if (settingsSession !== session) return;
    $('#modal').innerHTML = `${modalHeader('Исполнители')}<p class="form-error">${escapeHTML(error.message)}</p><button class="button secondary" id="retry-executors">Повторить</button>`;
    $$('[data-close-modal]',$('#modal')).forEach(button => button.onclick = closeModal);
    $('#retry-executors').onclick = action(showExecutorSettings);
  }
}
function addProfile(session,kind) {
  const name = {chatgpt:'ChatGPT',codex:'Codex CLI',claude:'Claude Code','openai-compatible':'API-исполнитель'}[kind];
  const config = {id:uid('executor'),name,kind,command:['codex','claude'].includes(kind) ? kind : '',model:'',baseUrl:'',apiKeyEnv:''};
  session.configs.push(config);
  session.changed.add(config.id);
  renderExecutorSettings(session);
}
function createAccountPanel(session) {
  const hasProfile = () => session.configs.some(config => config.kind === 'chatgpt');
  return FlowlineChatGPT.account({
    api,active:() => settingsSession === session,
    draw:state => {
      const area = $('#chatgpt-account');
      if (!area) return;
      const saved = session.configs.some(config => config.kind === 'chatgpt' && !session.changed.has(config.id));
      area.innerHTML = FlowlineChatGPT.accountHTML({...state,busy:state.busy || session.saving},hasProfile(),saved);
      $$('[data-chatgpt-action]',area).forEach(button => button.onclick = () => {
        const action = button.dataset.chatgptAction;
        if (action === 'add') addProfile(session,'chatgpt');
        else if (action === 'save') saveExecutorSettings(session);
        else session.account.request(action);
      });
    },
    onStatus:(status,completed) => {
      if (status.pending) return;
      for (const info of session.infos.filter(item => item.kind === 'chatgpt')) {
        info.available = status.connected;
        info.agentAvailable = status.agentAvailable;
        info.detail = status.connected ? '' : status.error || 'Подключите ChatGPT в разделе «Исполнители».';
      }
      if (completed && !hasProfile() && !session.saving) addProfile(session,'chatgpt');
      $$('[data-executor-id]').forEach(card => {
        const id = card.dataset.executorId;
        if (session.changed.has(id) || !session.infos.some(item => item.id === id && item.kind === 'chatgpt')) return;
        const badge = $('[data-executor-availability]',card);
        badge.textContent = status.connected ? 'Доступен' : 'Недоступен';
        badge.classList.toggle('available',status.connected);
      });
      if (!readonly() && session.infos.some(item => item.id === nodeById(selected)?.executor && item.kind === 'chatgpt')) renderInspector();
    }
  });
}
function executorField(config,key,label,placeholder = '',note = '') {
  const id = `executor-${config.id}-${key}`;
  return `<div class="field"><label class="field-label" for="${escapeHTML(id)}">${escapeHTML(label)}</label><input class="input" id="${escapeHTML(id)}" data-executor-field="${key}" value="${escapeHTML(config[key] || '')}" placeholder="${escapeHTML(placeholder)}" autocomplete="off" spellcheck="false">${note ? `<p class="field-help">${escapeHTML(note)}</p>` : ''}</div>`;
}
function renderExecutorSettings(session) {
  if (settingsSession !== session) return;
  $('#modal').innerHTML = `${modalHeader('Исполнители')}<section class="chatgpt-account" id="chatgpt-account" aria-label="Подключение ChatGPT"></section><div class="executor-list" id="executor-list">${session.configs.map(config => {
    const info = session.infos.find(item => item.id === config.id), changed = session.changed.has(config.id), apiKind = config.kind === 'openai-compatible';
    const detail = config.kind !== 'chatgpt' && !changed && info && !info.available ? info.detail || 'Исполнитель недоступен.' : '';
    return `<section class="executor-card" data-executor-id="${escapeHTML(config.id)}"><div class="executor-card-heading"><strong data-executor-title>${escapeHTML(config.name || 'Новый исполнитель')}</strong><span class="executor-availability ${!changed && info?.available ? 'available' : ''}" data-executor-availability>${changed ? 'Не сохранён' : info?.available ? 'Доступен' : 'Недоступен'}</span><button class="icon-button" type="button" data-remove-executor="${escapeHTML(config.id)}" aria-label="Удалить профиль ${escapeHTML(config.name)}">${icon('trash')}</button></div><p class="field-help" data-executor-detail ${detail ? '' : 'hidden'}>${escapeHTML(detail)}</p><div class="executor-fields">${executorField(config,'name','Название','Например, Codex · основная модель')}<div class="field"><label class="field-label" for="executor-${escapeHTML(config.id)}-kind">Тип исполнителя</label><select class="select-input" id="executor-${escapeHTML(config.id)}-kind" data-executor-kind>${[['chatgpt','ChatGPT · подписка'],['codex','Codex CLI'],['claude','Claude Code'],['openai-compatible','OpenAI-совместимый API']].map(([kind,name]) => `<option value="${kind}" ${config.kind === kind ? 'selected' : ''}>${name}</option>`).join('')}</select></div>${config.kind === 'chatgpt' ? '' : apiKind ? executorField(config,'baseUrl','Base URL','https://api.deepseek.com','Адрес API без ключа, логина и параметров.')+executorField(config,'apiKeyEnv','Переменная окружения с API-ключом','DEEPSEEK_API_KEY','Только имя переменной. Её значение задайте при запуске backend; браузер его не получает.') : executorField(config,'command','Команда или путь к CLI',config.kind === 'claude' ? 'claude' : 'codex','Только исполняемый файл, без shell-команды и аргументов. Авторизуйтесь в CLI отдельно.')} ${config.kind === 'chatgpt' ? '' : executorField(config,'model',apiKind ? 'Модель API' : 'Модель (необязательно)',apiKind ? 'deepseek-chat' : 'По умолчанию CLI',apiKind ? 'API-профиль возвращает текст; доступ к файлам и инструментам зависит от backend.' : 'Пустое поле использует модель, настроенную в CLI.')}</div><p class="field-help node-id">ID: ${escapeHTML(config.id)}</p></section>`;
  }).join('') || '<p class="empty-executors">Профилей пока нет. Добавьте CLI или API-исполнителя.</p>'}</div><div class="executor-add"><label class="field-label" for="new-executor-kind">Новый профиль</label><select class="select-input" id="new-executor-kind"><option value="chatgpt">ChatGPT · подписка</option><option value="codex">Codex CLI</option><option value="claude">Claude Code</option><option value="openai-compatible">OpenAI-совместимый API</option></select><button type="button" class="button secondary" id="add-executor">${icon('plus')}Добавить</button></div><p class="field-help">Удаление профиля не заменяет исполнителя в существующих блоках.</p><p class="form-error" id="executor-error" role="alert" hidden></p><div class="modal-actions"><button class="button secondary" id="refresh-executors" type="button">Проверить сохранённые</button><button class="button primary" id="save-executors" type="button">Сохранить профили</button></div>`;
  $$('[data-close-modal]',$('#modal')).forEach(button => button.onclick = closeModal);
  $$('[data-executor-id]').forEach(card => {
    const config = session.configs.find(item => item.id === card.dataset.executorId);
    const changed = () => {
      session.changed.add(config.id);
      $('[data-executor-availability]',card).textContent = 'Не сохранён';
      $('[data-executor-availability]',card).classList.remove('available');
      $('[data-executor-detail]',card).textContent = '';
      $('[data-executor-detail]',card).hidden = true;
      $('[data-executor-title]',card).textContent = config.name || 'Новый исполнитель';
    };
    $$('[data-executor-field]',card).forEach(field => field.oninput = () => { config[field.dataset.executorField] = field.value; changed(); });
    $('[data-executor-kind]',card).onchange = event => {
      config.kind = event.target.value;
      if (config.kind === 'chatgpt') { config.command = config.model = config.baseUrl = config.apiKeyEnv = ''; }
      else if (config.kind === 'openai-compatible') { config.command = ''; config.baseUrl ||= ''; config.apiKeyEnv ||= ''; }
      else { config.command = config.kind; config.baseUrl = ''; config.apiKeyEnv = ''; }
      changed(); renderExecutorSettings(session);
    };
  });
  $$('[data-remove-executor]').forEach(button => button.onclick = () => {
    session.configs = session.configs.filter(config => config.id !== button.dataset.removeExecutor);
    renderExecutorSettings(session);
  });
  $('#add-executor').onclick = () => {
    const kind = $('#new-executor-kind').value;
    addProfile(session,kind);
    $$('[data-executor-id]').at(-1)?.scrollIntoView({block:'center',behavior:'smooth'});
  };
  $('#save-executors').onclick = () => saveExecutorSettings(session);
  $('#refresh-executors').onclick = async () => {
    setExecutorSettingsBusy(session,true);
    try {
      const data = await api('/executors');
      if (settingsSession !== session) return;
      executors = data.executors || [];
      session.infos = executors; renderExecutorSettings(session); session.account.request(); renderNodes(); renderInspector();
    } catch (error) { executorSettingsError(session,error.message); }
    finally { setExecutorSettingsBusy(session,false); }
  };
  setExecutorSettingsBusy(session,session.saving);
}
function setExecutorSettingsBusy(session,value) {
  session.saving = value;
  if (settingsSession !== session) return;
  $$('input,select,button:not([data-close-modal])',$('#modal')).forEach(element => element.disabled = value);
  session.account.render();
  $('#save-executors').textContent = value ? 'Проверка…' : 'Сохранить профили';
}
function executorSettingsError(session,message) {
  if (settingsSession !== session) return;
  $('#executor-error').textContent = message;
  $('#executor-error').hidden = false;
}
async function saveExecutorSettings(session) {
  if (settingsSession !== session || session.saving || session.loading) return;
  const errors = FlowlineExecutors.validate(session.configs);
  if (errors.length) { executorSettingsError(session,errors.join('\n')); return; }
  setExecutorSettingsBusy(session,true);
  try {
    const data = await api('/executors',{method:'POST',body:JSON.stringify({configs:FlowlineExecutors.payload(session.configs)})});
    if (settingsSession && settingsSession !== session) return;
    executors = data.executors || [];
    renderNodes(); renderInspector();
    if (settingsSession !== session) return;
    session.configs = FlowlineExecutors.payload(data.configs || []); session.infos = executors; session.changed.clear();
    renderExecutorSettings(session); toast('Профили исполнителей сохранены.');
  } catch (error) { executorSettingsError(session,error.message); }
  finally { setExecutorSettingsBusy(session,false); }
}

$$('[data-icon]').forEach(element => element.innerHTML = icon(element.dataset.icon));
$('#repo-select').onchange = action(async () => { contextSelection = {repositoryId:$('#repo-select').value,branch:'',pr:''}; await loadContext(); });
$('#branch-select').onchange = () => { contextSelection.branch = $('#branch-select').value; updateContextMessage(); };
$('#pr-select').onchange = () => { contextSelection.pr = $('#pr-select').value; updateContextMessage(); };
$('#refresh-context').onclick = action(loadContext);
$('#add-repository').onclick = addRepositoryModal;
$('#empty-repository').onclick = addRepositoryModal;
$('#pipeline-list').onclick = event => { const button = event.target.closest('[data-pipeline]'); if (button) openPipeline(button.dataset.pipeline); };
$$('[data-view]').forEach(button => button.onclick = action(() => { if (button.dataset.view === 'editor' && readonly()) openPipeline(activeId); else setView(button.dataset.view); }));
$('.brand').onclick = event => { event.preventDefault(); openPipeline(activeId); };
$('#return-editor').onclick = () => openPipeline(activeId);
$('#add-block').onclick = showPalette; $('#empty-add').onclick = showPalette;
$('#save-button').onclick = action(() => savePipeline()); $('#run-button').onclick = action(startRun);
$('#new-pipeline').onclick = () => nameModal(true); $('#rename-pipeline').onclick = () => nameModal(false);
$('#executor-settings').onclick = action(showExecutorSettings);
$('#zoom-in').onclick = () => changeZoom(.1); $('#zoom-out').onclick = () => changeZoom(-.1);
$('#zoom-reset').onclick = () => changeZoom(1-zoom); $('#fit-canvas').onclick = () => fitCanvas(true);
$('#modal-overlay').onclick = event => { if (event.target === $('#modal-overlay')) closeModal(); };
$('#nodes').onclick = event => {
  if (suppressClick) return;
  const port = event.target.closest('[data-port]');
  if (port) {
    if (!editable()) return;
    const id = port.dataset.nodeId;
    if (['out','yes','no'].includes(port.dataset.port)) { const branch = port.dataset.port === 'out' ? '' : port.dataset.port; pendingConnection = pendingConnection === id && pendingBranch === branch ? null : id; pendingBranch = branch; connectionPointer = null; renderHeader(); renderNodes(); }
    else if (pendingConnection) connect(pendingConnection,id,port.dataset.port,'',pendingBranch);
    else toast('Сначала выберите выход справа у исходного блока.');
    return;
  }
  const card = event.target.closest('[data-node]'); if (card) selectNode(card.dataset.node);
};
$('#edges').onclick = event => { if (event.target.closest('[data-loop-edge]')) { action(showLoopSettings)(event); return; } const edge = event.target.closest('[data-from]'); if (edge) removeEdge(edge.dataset.from,edge.dataset.to,edge.dataset.branch || ''); };
$('#edges').onkeydown = event => { if (!['Enter',' '].includes(event.key)) return; if (event.target.closest('[data-loop-edge]')) { event.preventDefault(); action(showLoopSettings)(event); return; } const edge = event.target.closest('[data-from]'); if (edge) { event.preventDefault(); removeEdge(edge.dataset.from,edge.dataset.to,edge.dataset.branch || ''); } };
$('#nodes').onkeydown = event => {
  if (event.target.closest('button')) return;
  const card = event.target.closest('[data-node]');
  if (card && ['Enter',' '].includes(event.key)) { event.preventDefault(); selectNode(card.dataset.node); }
  if (card && editable() && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault(); const node = nodeById(card.dataset.node), distance = event.shiftKey ? 50 : 10;
    if (event.key === 'ArrowUp') node.y = Math.max(0,node.y-distance);
    if (event.key === 'ArrowDown') node.y += distance;
    if (event.key === 'ArrowLeft') node.x = Math.max(0,node.x-distance);
    if (event.key === 'ArrowRight') node.x += distance;
    markDirty(); renderNodes(); $$('[data-node]').find(item => item.dataset.node === node.id)?.focus();
  }
};
$('#canvas').addEventListener('pointerdown',event => {
  if (event.button !== 0 || event.target.closest('button,.edge-hit')) return;
  const header = event.target.closest('.node-header');
  if (header && editable()) {
    const node = nodeById(header.closest('[data-node]').dataset.node);
    drag = {type:'node',id:node.id,startX:event.clientX,startY:event.clientY,x:node.x,y:node.y,moved:false};
  } else if (!event.target.closest('.node')) { drag = {type:'pan',startX:event.clientX,startY:event.clientY,x:pan.x,y:pan.y,moved:false}; $('#canvas').classList.add('panning'); }
  if (drag) $('#canvas').setPointerCapture(event.pointerId);
});
$('#canvas').addEventListener('pointermove',event => {
  if (pendingConnection) {
    const port = event.target?.closest('[data-port]');
    const target = port && ['in','prompt'].includes(port.dataset.port) && port.dataset.nodeId !== pendingConnection;
    connectionPointer = {x:event.clientX,y:event.clientY,...(target ? {targetId:port.dataset.nodeId,port:port.dataset.port} : {})};
    renderConnectionPreview();
  }
  if (!drag) return;
  const dx = event.clientX-drag.startX, dy = event.clientY-drag.startY;
  if (Math.abs(dx)+Math.abs(dy)>4) drag.moved = true;
  if (drag.type === 'pan') { pan.x = drag.x+dx; pan.y = drag.y+dy; transformWorld(); }
  else if (drag.moved) {
    const node = nodeById(drag.id); node.x = Math.max(0,Math.round((drag.x+dx/zoom)/10)*10); node.y = Math.max(0,Math.round((drag.y+dy/zoom)/10)*10);
    const card = $$('[data-node]').find(item => item.dataset.node === node.id); card.style.left = `${node.x}px`; card.style.top = `${node.y}px`; renderEdges(); renderMinimap();
  }
});
function finishDrag(event) {
  if (!drag) return;
  if (drag.moved) { if (drag.type === 'pan') transformWorld(true); else markDirty(); suppressClick = true; setTimeout(() => suppressClick = false,100); }
  else if (drag.type === 'pan') { pendingConnection = null; closeInspector(); renderHeader(); }
  drag = null; $('#canvas').classList.remove('panning');
  if ($('#canvas').hasPointerCapture(event.pointerId)) $('#canvas').releasePointerCapture(event.pointerId);
}
$('#canvas').addEventListener('pointerup',finishDrag);
$('#canvas').addEventListener('pointercancel',finishDrag);
$('#canvas').addEventListener('wheel',event => { event.preventDefault(); if (event.ctrlKey || event.metaKey) changeZoom(event.deltaY>0 ? -.05 : .05); else { pan.x -= event.deltaX; pan.y -= event.deltaY; transformWorld(true); } },{passive:false});
document.addEventListener('keydown',event => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(event.target.tagName);
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (templateManager?.editing) templateManager.save(); else if (settingsSession) saveExecutorSettings(settingsSession); else if (view !== 'templates') action(() => savePipeline())(event); return; }
  if (event.key === 'Escape') { if (!$('#modal-overlay').hidden) closeModal(); else if (pendingConnection) { pendingConnection = null; renderHeader(); renderNodes(); } else closeInspector(); }
  if (!typing && event.key === 'Delete' && selected && $('#modal-overlay').hidden) deleteNode(selected);
  if (event.key === 'Tab' && !$('#modal-overlay').hidden) {
    const focusable = $$('button,input,select,textarea,a[href]',$('#modal')).filter(element => !element.disabled && !element.hidden);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});
window.addEventListener('beforeunload',event => { if (dirty.size) { event.preventDefault(); event.returnValue = ''; } });
async function bootstrap() {
  $('#run-button').disabled = $('#save-button').disabled = $('#add-block').disabled = true;
  showContextMessage('Подключение к локальному серверу…');
  try {
    const data = await api('/bootstrap?runView=summary');
    repositories = data.repositories || []; pipelines = data.pipelines || []; runs = data.runs || []; executors = data.executors || [];
    publication = data.publication || publication;
    if (typeof FlowlineTemplates !== 'undefined') getTemplateManager().hydrate(data.templates);
    saved = new Set(pipelines.map(item => item.id));
    if (!pipelines.length) pipelines.push(makePipeline());
    activeId = pipelines[0].id; ready = true;
    renderAll(); restoreViewport(); renderRepositorySelect(); await loadContext(); schedulePoll();
  } catch (error) {
    showError(error); showContextMessage('Не удалось загрузить приложение. Запустите локальный сервер и перезагрузите страницу.',true);
  }
}
bootstrap();
