'use strict';
(function(root) {
  const labels = {settings:'Настройки',input:'Input',output:'Output',logs:'Logs'};
  const keys = Object.keys(labels);
  const esc = value => String(value ?? '').replace(/[&<>"']/g,char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const note = value => `<p class="inspector-note">${esc(value)}</p>`;
  const block = (title, value) => value ? `<section><strong>${esc(title)}</strong><pre>${esc(value)}</pre></section>` : '';
  const row = value => `<div class="preview-row">${esc(value)}</div>`;

  function bar() {
    return `<div class="run-tabs inspector-tabs" role="tablist" aria-label="Данные блока">${keys.map(key =>
      `<button type="button" class="run-tab" id="inspector-tab-${key}" role="tab" data-inspector-tab="${key}" aria-controls="${key==='settings'?'block-settings':'block-preview'}">${labels[key]}</button>`
    ).join('')}</div>`;
  }

  function preview({pipeline,node,sources,context,formatJSON,labels},tab,detail) {
    if (tab === 'logs') return note('В черновике нет логов. Выберите запуск, чтобы посмотреть журнал выполнения.');
    if (tab === 'output') {
      const results = (node.outputs || []).map(out => row(out.format === 'json' ? `${out.name} · JSON` :
        out.source && out.source !== out.name ? `${out.name} · ${out.source}` : out.name)).join('');
      const docs = (node.artifactOutputs || []).map(item => row(`Документ · ${item.name}`)).join('');
      return node.type === 'text' ? (block(node.outputs?.[0]?.name || 'Текст',node.text) || note('Текст пока пуст.')) + docs
        : '<strong>Ожидаемые результаты</strong>' + (results || note('Результаты не настроены.')) + docs + note('Значения появятся при выполнении блока.');
    }
    if (node.type === 'text') return note('Text — источник данных. Входов нет.');
    const sections = detail?.sections || {};
    const friendly = value => value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g,(token,key) => {
      const alias = Object.hasOwn(node.inputs || {},key) && node.inputs[key];
      const matches = sources.filter(item => alias
        ? item.nodeId === alias.nodeId && item.outputId === alias.outputId
        : key === item.nodeId+'.'+item.name || key === item.name);
      if (matches.length !== 1) return token;
      const source = matches[0];
      return `«${source.nodeName} / ${source.name}»`;
    });
    const data = sections.inputJsonTemplate ?? node.inputJson;
    const prompt = sources.find(item => item.nodeId === node.promptSource?.nodeId && item.outputId === node.promptSource?.outputId);
    const instructions = node.promptSource
      ? block('Инструкции из блока',prompt ? `${prompt.nodeName} / ${prompt.name}` : 'Источник недоступен')
      : block('Инструкции',friendly(sections.promptTemplate ?? node.prompt ?? ''));
    const references = sources.map(item => row(`${item.nodeName} / ${item.name}`)).join('');
    const documents = (node.artifactInputs || []).filter(item => item.nodeId).map(item =>
      row(`${item.name} · ${pipeline.nodes.find(source => source.id === item.nodeId)?.name || 'Источник недоступен'}`)).join('');
    const pinned = Object.entries(sections.artifacts || {}).map(([name,value]) => {
      const label = labels?.get(value.id)?.name || name;
      return `<details class="result-section"><summary>${esc(label)} · версия ${esc(value.version)}</summary><small>artifacts.${esc(name)}.content</small><pre>${esc(value.content)}</pre></details>`;
    }).join('');
    const git = [context.repository,context.branch,context.pr && '#'+context.pr].filter(Boolean).join(' · ');
    const raw = data && friendly(data) !== data
      ? `<details class="result-section"><summary>Исходный шаблон</summary><pre>${esc(data)}</pre></details>` : '';
    return (detail?.errors || []).map(message => `<p class="form-error">${esc(message)}</p>`).join('') +
      (references ? '<strong>Из связанных блоков</strong>'+references : '') +
      (data && !/^\s*\{\s*\}\s*$/.test(data) ? block('Шаблон входа',friendly(formatJSON(data))) : '') + raw +
      (node.type === 'condition' ? '' :
        (node.type === 'cmd' ? block('Скрипт',sections.command ?? node.command) : instructions) +
        block('Контекст проекта',sections.projectContext?.instructions) + documents + pinned + block('Git',git)) +
      note('Значения ссылок подставятся при запуске.');
  }

  function bind(panel,options) {
    const {pipeline,node,load,openRun,history,formatTime,statusNames} = options;
    const buttons = [...panel.querySelectorAll('[data-inspector-tab]')];
    const get = id => panel.querySelector('#'+id);
    const settings = get('block-settings'), body = get('block-preview'), footer = get('block-actions');
    let active = 'settings', request = 0;
    function select(tab) {
      active = tab;
      const sequence = ++request;
      const editing = tab === 'settings';
      settings.hidden = footer.hidden = !editing;
      body.hidden = editing;
      get('node-name').readOnly = !editing;
      for (const button of buttons) {
        const chosen = button.dataset.inspectorTab === tab;
        button.setAttribute('aria-selected',String(chosen));
        button.tabIndex = chosen ? 0 : -1;
      }
      if (editing) return;
      body.setAttribute('aria-labelledby','inspector-tab-'+tab);
      const runs = history().filter(run => run.pipelineId === pipeline.id)
        .sort((a,b) => b.createdAt.localeCompare(a.createdAt));
      body.innerHTML = '<div class="preview-source">Предпросмотр · черновик</div>' +
        (runs.length ? `<select class="select-input" aria-label="Открыть снимок запуска" id="inspect-run"><option value="">Открыть данные запуска…</option>${runs.map(run =>
          `<option value="${esc(run.id)}">${esc([formatTime(run.createdAt),run.context?.branch,statusNames[run.status],run.id.slice(0,7)].filter(Boolean).join(' · '))}</option>`).join('')}</select>`
          : note('У пайплайна пока нет запусков.')) + '<div id="preview-fields"></div>';
      const current = () => sequence === request && get('block-preview') === body;
      const picker = get('inspect-run');
      let choice = 0;
      if (picker) picker.onchange = () => {
        const id = picker.value, selected = ++choice;
        picker.value = '';
        if (id) openRun(id,tab,() => selected === choice && current());
      };
      const target = get('preview-fields');
      target.innerHTML = preview(options,tab);
      if (tab !== 'input' || node.type === 'text' || node.type === 'condition') return;
      if (!options.context.repositoryId) {
        target.innerHTML += note('Выберите репозиторий для предпросмотра контекста.');
        return;
      }
      target.innerHTML += note('Загрузка контекста…');
      load().then(data => {
        if (!current()) return;
        const detail = data.nodes?.find(item => item.nodeId === node.id);
        if (!detail) throw Error('Нет предпросмотра для выбранного блока.');
        target.innerHTML = preview(options,tab,detail);
      }).catch(error => {
        if (current()) target.innerHTML = preview(options,tab) + `<p class="form-error">${esc(error.message)}</p>`;
      });
    }
    for (const button of buttons) {
      button.onclick = () => select(button.dataset.inspectorTab);
      button.onkeydown = event => {
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
        event.preventDefault();
        const index = keys.indexOf(active);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length-1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
        select(keys[next]);
        buttons[next].focus();
      };
    }
    select(options.tab || 'settings');
    return {get tab(){return active;},refresh(){if(active !== 'settings') select(active);}};
  }
  const exported = {bar,bind,preview};
  if (typeof module !== 'undefined') module.exports = exported;
  else root.FlowlineInspectorTabs = exported;
})(globalThis);
