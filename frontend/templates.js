'use strict';
(function (root) {
  const chatgpt = typeof module !== 'undefined' && module.exports ? require('./chatgpt.js') : root.FlowlineChatGPT;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const streams = ['stdout','stderr','exitCode'];
  const builtins = ['context','repository','branch','commit','pull_request','loop_iteration','loop_feedback'];
  const typeLabels = {ai:'AI',cmd:'CMD',text:'Text'};
  const defaultOutputs = type => type === 'cmd' ? streams.map(source => ({name:source,source})) : [{name:type === 'text' ? 'text' : 'result'}];

  function fresh(type, id, executor = '') {
    return {id,name:'',type,executor:type === 'ai' ? executor : '',prompt:type === 'ai' ? 'Выполни задачу, используя JSON-вход. Верни результат.' : '',command:type === 'cmd' ? 'input=$(cat)\nprintf \'%s\\n\' "$input"' : '',...(type === 'text' ? {text:''} : {}),inputJson:'{}',outputs:defaultOutputs(type)};
  }
  function payload(template) {
    const cmd = template.type === 'cmd', text = template.type === 'text';
    return {
      id:template.id,name:template.name,type:template.type,
      executor:cmd || text ? '' : template.executor || '',prompt:cmd || text ? '' : template.prompt || '',
      ...(!cmd && !text && template.chatgptMode ? {chatgptMode:template.chatgptMode} : {}),
      ...(!cmd && !text && template.chatgptModel ? {chatgptModel:template.chatgptModel} : {}),
      command:cmd ? template.command || '' : '',...(text ? {text:template.text ?? ''} : {}),inputJson:text ? '{}' : template.inputJson ?? '{}',
      outputs:(template.outputs || []).map(output => ({...(output.key ? {key:output.key} : {}),name:output.name,...(cmd ? {source:output.source || output.name} : {}),...(!cmd && !text && output.format ? {format:output.format} : {})})),
      ...(template.artifactOutputs?.length ? {artifactOutputs:template.artifactOutputs.map(item=>({key:item.key,name:item.name,kind:item.kind,...(item.outputKey?{outputKey:item.outputKey}:{path:item.path})}))} : {}),
      ...(template.checkPolicy ? {checkPolicy:{decisionOutputKey:template.checkPolicy.decisionOutputKey,feedbackOutputKey:template.checkPolicy.feedbackOutputKey}} : {})
    };
  }
  function promptBlock(node, graph) {
    const link = node.promptSource;
    return link && graph?.nodes?.find(source => source.id === link.nodeId && source.type === 'text' &&
      source.outputs?.some(output => output.id === link.outputId));
  }
  function capture(node, id, graph) {
    if (node.type === 'condition') throw new Error('Шаблоны блока «Условие» пока не поддерживаются.');
    const keys = new Map((node.outputs || []).map((output,index)=>[output.id,`output_${index+1}`]));
    const portable={...node,id,type:['cmd','text'].includes(node.type) ? node.type : 'ai',outputs:(node.outputs || []).map(output=>({...output,key:keys.get(output.id)}))};
    if (node.promptSource) portable.prompt = promptBlock(node,graph)?.text ?? '';
    if(node.artifactOutputs)portable.artifactOutputs=node.artifactOutputs.map((item,index)=>({key:`artifact_${index+1}`,name:item.name,kind:item.kind,...(item.outputId?{outputKey:keys.get(item.outputId)}:{path:item.path})}));
    if(node.checkPolicy)portable.checkPolicy={decisionOutputKey:keys.get(node.checkPolicy.decisionOutputId),feedbackOutputKey:keys.get(node.checkPolicy.feedbackOutputId)};
    return payload(portable);
  }
  function instantiate(template, newID, x, y) {
    const definition = payload(template);
    const keys = new Map();
    const outputs=definition.outputs.map((output,index)=>{const id=newID('output');keys.set(output.key || `output_${index+1}`,id);const {key,...value}=output;return {...value,id};});
    const instance={...definition,id:newID('node'),x,y,inputs:{},outputs};
    if(definition.artifactOutputs)instance.artifactOutputs=definition.artifactOutputs.map(item=>({id:newID('declaration'),name:item.name,kind:item.kind,...(item.outputKey?{outputId:keys.get(item.outputKey)}:{path:item.path})}));
    if(definition.checkPolicy)instance.checkPolicy={decisionOutputId:keys.get(definition.checkPolicy.decisionOutputKey),feedbackOutputId:keys.get(definition.checkPolicy.feedbackOutputKey)};
    return instance;
  }
  function validate(template) {
    const issues = [];
    if (!template.name?.trim() || template.name.length > 200) issues.push('Укажите название до 200 символов.');
    if (!Object.hasOwn(typeLabels,template.type)) issues.push('Выберите тип AI, CMD или Text.');
    if (template.type === 'ai') {
      if (!template.executor?.trim()) issues.push('Выберите исполнителя в поле «Исполнитель AI».');
      if (!template.prompt?.trim()) issues.push('Заполните поле «Инструкции».');
    }
    if (template.type === 'cmd' && !template.command?.trim()) issues.push('Задайте скрипт CMD.');
    if (template.type === 'text') {
      if (typeof (template.text ?? '') !== 'string') issues.push('Значение Text должно быть текстом.');
      if (template.outputs?.length !== 1) issues.push('У Text должен быть один выход.');
    } else {
      try {
        const input = JSON.parse(template.inputJson ?? '{}');
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
      } catch { issues.push('Входные данные должны быть JSON-объектом.'); }
    }
    if (!template.outputs?.length || template.outputs.length > 100) issues.push('Добавьте от 1 до 100 выходов.');
    const names = new Set();
    for (const output of template.outputs || []) {
      if (typeof output.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(output.name) || builtins.includes(output.name) || names.has(output.name)) issues.push('Имена выходов должны быть уникальными: латиница, цифры и _, без служебных имён.');
      names.add(output.name);
      if (template.type === 'cmd' && !streams.includes(output.source || output.name)) issues.push('Выберите источник stdout, stderr или exitCode.');
    }
    const outputKeys=new Set((template.outputs || []).map((output,index)=>output.key || `output_${index+1}`));
    if(template.checkPolicy && (template.type!=='ai' || !outputKeys.has(template.checkPolicy.decisionOutputKey) || !outputKeys.has(template.checkPolicy.feedbackOutputKey)))issues.push('Выберите существующие выходы решения и обратной связи.');
    const declarationKeys=new Set();
    for (const item of template.artifactOutputs || []) {
      if (!item?.key || declarationKeys.has(item.key) || !item.name?.trim() ||
          !['text','markdown','json'].includes(item.kind) || (!!item.outputKey === !!item.path) ||
          (item.outputKey && !outputKeys.has(item.outputKey))) {
        issues.push('Проверьте ключи, формат и источники артефактов.');
      }
      declarationKeys.add(item?.key);
    }
    return [...new Set(issues)];
  }
  function section(key, title, summary, content) {
    return `<details class="config-section" data-config-section="template-${key}"><summary><span>${title}</span><span class="config-summary" id="template-${key}-summary">${escape(summary)}</span></summary>${content}</details>`;
  }
  const issueFields = {
    inputs:/Входные данные/, outputs:/выходов|источник stdout|один выход/i,
    documents:/артефакт/i, check:/решения и обратной связи/
  };
  function summaries(template, artifactError) {
    const issues = validate(template);
    const defaults = defaultOutputs(template.type);
    const outputs = template.outputs || [];
    const standard = outputs.length === defaults.length && outputs.every((item,i) =>
      !item.format && item.name === defaults[i].name && (!defaults[i].source || (item.source || item.name) === defaults[i].source));
    const configured = [];
    const invalid = key => issues.some(issue => issueFields[key].test(issue)) || (key === 'documents' && artifactError);
    const labels = {
      inputs:/^\{\s*\}$/.test((template.inputJson ?? '{}').trim()) ? '' : 'JSON настроен',
      outputs:standard ? '' : outputs.map(item=>item.name + (item.format === 'json' ? ' · JSON' : '')).join(', '),
      documents:template.artifactOutputs?.length ? String(template.artifactOutputs.length) : '',
      check:template.checkPolicy ? 'Настроена' : ''
    };
    const headings = {inputs:'JSON',outputs:'Результаты',documents:'Документы',check:'Проверка'};
    const errors = [];
    for (const key of Object.keys(labels)) {
      if (invalid(key)) {
        labels[key] = 'Проверьте настройки';
        errors.push(headings[key]);
      } else if (labels[key]) configured.push(headings[key]);
    }
    labels.outputs ||= 'Стандартные';
    labels.advanced = errors.length ? 'Ошибка · '+errors.join(', ') : configured.join(', ');
    return labels;
  }

  function executorFields(template, executors) {
    const profile = executors.find(item=>item.id===template.executor);
    const compact = profile?.available && executors.filter(item=>item.available).length === 1;
    const picker = compact
      ? `<p class="template-executor-name" id="template-executor">Исполнитель · ${escape(profile.name)}</p>`
      : `<div class="field"><label class="field-label" for="template-executor">Исполнитель AI</label>
        <select class="select-input" id="template-executor"><option value="">Выберите исполнителя</option>
          ${template.executor && !profile ? `<option selected value="${escape(template.executor)}">${escape(template.executor)} · недоступен</option>` : ''}
          ${executors.map(item => `<option value="${escape(item.id)}" ${item.id === template.executor ? 'selected' : ''}>${escape(item.name)}${item.available ? '' : ' · недоступен'}</option>`).join('')}
        </select></div>`;
    return picker + chatgpt.fields('template',template,profile);
  }

  function form(template, executors, state = {}) {
    const cmd = template.type === 'cmd', text = template.type === 'text';
    const summary = summaries(template,state.artifactError);
    const task = text ? 'text' : cmd ? 'command' : 'prompt';
    const label = text ? 'Текст' : cmd ? 'Скрипт CMD · Bash' : 'Инструкции';
    const inputs = text ? '' : section('inputs','Данные для блока',summary.inputs,`<div class="field"><label class="field-label" for="template-json">JSON</label><textarea class="input json-input code-input" id="template-json" spellcheck="false">${escape(template.inputJson ?? '{}')}</textarea></div>`);
    const outputs = section('outputs','Результаты',summary.outputs, `<div class="field"><div class="field-label">Имена результатов</div>${(template.outputs || []).map((output,index) => `<div class="output-row">${cmd ? `<select class="select-input" data-template-source="${index}" aria-label="Источник результата">${streams.map(source => `<option value="${source}" ${(output.source || output.name) === source ? 'selected' : ''}>${source}</option>`).join('')}</select>` : ''}<input class="input" data-template-output="${index}" aria-label="Имя результата" maxlength="80" value="${escape(output.name)}">${cmd || text ? '' : `<select class="select-input" aria-label="Формат результата" data-template-format="${index}"><option value="">Текст</option><option value="json" ${output.format === 'json' ? 'selected' : ''}>JSON</option></select>`}${text ? '' : `<button class="icon-button" type="button" data-template-remove="${index}" aria-label="Удалить выход ${escape(output.name)}">×</button>`}</div>`).join('')}${text ? '' : '<button class="button secondary" id="template-add-output" type="button">+ Добавить результат</button>'}</div>`);
    return `<div class="template-identity">
      <div class="field"><label class="field-label" for="template-name">Название</label><input class="input" id="template-name" maxlength="200" required placeholder="Например, Разработчик" value="${escape(template.name)}"></div>
      <div class="field"><label class="field-label" for="template-type">Тип блока</label><select class="select-input" id="template-type">${Object.entries(typeLabels).map(([type,label]) => `<option value="${type}" ${template.type===type?'selected':''}>${label}</option>`).join('')}</select></div>
    </div>
    ${cmd || text ? '' : executorFields(template,executors)}
    ${state.sourceNote ? `<p class="template-source-note">${escape(state.sourceNote)}</p>` : ''}
    <div class="field"><label class="field-label" for="template-${task}">${label}</label><textarea class="input prompt-input${cmd?' code-input':''}" id="template-${task}" spellcheck="false">${escape(template[task])}</textarea></div>
    <details class="config-section template-advanced" id="template-advanced">
      <summary><span>Дополнительно</span><span id="template-advanced-summary" class="config-summary">${escape(summary.advanced)}</span></summary>
      ${inputs}${outputs}${advancedForm(template,state.artifactText,summary)}
    </details>`;
  }

  function documentFields(template) {
    const formats = [['text','Текст'],['markdown','Markdown'],['json','JSON']];
    const option = (value,label,selected) => `<option value="${escape(value)}"${selected?' selected':''}>${escape(label)}</option>`;
    const sources = template.outputs.map((output,index)=>[output.key || `output_${index+1}`,output.name]);
    return (template.artifactOutputs || []).map((item,i)=>`<div class="artifact-declaration">
      <div class="template-document-name">
        <label class="field-label">Название документа<input class="input" data-doc-name="${i}" value="${escape(item.name)}"></label>
        <button type="button" class="icon-button" data-doc-remove="${i}" aria-label="Удалить документ ${escape(item.name)}">×</button>
      </div>
      <div class="template-document-source">
        <label class="field-label">Формат<select class="select-input" data-doc-kind="${i}">
          ${formats.some(([kind])=>kind===item.kind) ? '' : option(item.kind,'Неизвестный формат',true)}
          ${formats.map(([kind,label])=>option(kind,label,kind===item.kind)).join('')}
        </select></label>
        <label class="field-label">Источник<select class="select-input" data-doc-source="${i}">
          ${option('','Файл из рабочего дерева',!item.outputKey)}
          ${item.outputKey && !sources.some(([key])=>key===item.outputKey) ? option(item.outputKey,'Результат недоступен',true) : ''}
          ${sources.map(([key,label])=>option(key,label,key===item.outputKey)).join('')}
        </select></label>
      </div>
      ${item.outputKey ? '' : `<label class="field-label">Путь к файлу<input class="input" data-doc-path="${i}" placeholder="docs/spec.md" value="${escape(item.path)}"></label>`}
    </div>`).join('') + '<button class="button secondary" type="button" id="template-add-document">+ Добавить документ</button>';
  }
  function advancedForm(template, artifactText, summary) {
    return section('documents','Документы',summary.documents, `<div id="template-document-fields">${documentFields(template)}</div>
      <details class="config-section" id="template-raw"><summary>Редактировать JSON</summary>
      <div class="field"><label class="field-label" for="template-artifacts">JSON документов</label><textarea class="input json-input code-input" id="template-artifacts" spellcheck="false">${escape(artifactText ?? JSON.stringify(template.artifactOutputs || [],null,2))}</textarea><small>Ключи результатов: ${template.outputs.map((item,index)=>escape(`${item.key || `output_${index+1}`}: ${item.name}`)).join(' · ')}</small></div></details>`) + (template.type==='ai' ? section('check','Проверка результата',summary.check, `<div class="field"><label><input type="checkbox" id="template-check" ${template.checkPolicy?'checked':''}> Проверяющий блок</label></div>${template.checkPolicy?['decisionOutputKey','feedbackOutputKey'].map(key=>`<div class="field"><label class="field-label" for="template-check-${key}">${key==='decisionOutputKey'?'Решение':'Обратная связь'}</label><select class="select-input" id="template-check-${key}" data-template-check="${key}"><option value="">Выберите результат</option>${(template.outputs||[]).map((output,index)=>`<option value="${escape(output.key || `output_${index+1}`)}" ${template.checkPolicy[key]===(output.key || `output_${index+1}`)?'selected':''}>${escape(output.name)}</option>`).join('')}</select></div>`).join(''):''}`) : '');
  }

  function create({element,api,getExecutors,newID,openModal,closeModal,modalHeader,getModal,onUse,onSaved,onDevelopment,icon}) {
    let items = [], loading = false, error = '', version = 0, session = null, supported = false;
    const byID = id => items.find(item => item.id === id);
    const $ = selector => getModal().querySelector(selector);
    const $$ = selector => [...getModal().querySelectorAll(selector)];

    function render() {
      element.innerHTML = `<div class="templates-heading"><h1>Шаблоны</h1><div class="heading-actions"><button class="icon-button" data-template-refresh title="Обновить шаблоны" aria-label="Обновить шаблоны" ${loading ? 'disabled' : ''}>${icon('history')}</button><button class="button primary" data-template-new ${!supported || loading ? 'disabled' : ''}>${icon('plus')}Создать шаблон</button></div></div>${error ? `<p class="form-error" role="alert">${escape(error)}</p>` : ''}${loading ? '<p class="templates-empty" role="status">Загрузка шаблонов…</p>' : `<div class="template-grid">${items.map(item => `<article class="template-card"><div class="template-card-heading"><span class="template-kind">${typeLabels[item.type] || 'AI'}</span><h2>${escape(item.name)}</h2></div><p class="template-preview">${escape(item.type === 'text' ? item.text : item.type === 'cmd' ? item.command : item.prompt)}</p><div class="template-card-actions"><button class="button secondary" data-template-use="${escape(item.id)}">Использовать</button><button class="icon-button" data-template-edit="${escape(item.id)}" aria-label="Изменить шаблон ${escape(item.name)}" title="Изменить">${icon('edit')}</button><button class="icon-button" data-template-delete="${escape(item.id)}" aria-label="Удалить шаблон ${escape(item.name)}" title="Удалить">${icon('trash')}</button></div></article>`).join('') || (error ? '' : '<p class="templates-empty">Шаблонов пока нет.</p>')}</div>`}`;
      element.querySelector('[data-template-new]').onclick = () => edit();
      if (onDevelopment) {
        const button = element.ownerDocument.createElement('button');
        button.className = 'button secondary'; button.textContent = 'Разработчик и Тестировщик';
        button.disabled = !supported || loading; button.onclick = onDevelopment;
        element.querySelector('.heading-actions').prepend(button);
      }
      element.querySelector('[data-template-refresh]').onclick = load;
      element.querySelectorAll('[data-template-edit]').forEach(button => button.onclick = () => edit(byID(button.dataset.templateEdit)));
      element.querySelectorAll('[data-template-use]').forEach(button => button.onclick = () => onUse(byID(button.dataset.templateUse)));
      element.querySelectorAll('[data-template-delete]').forEach(button => button.onclick = () => remove(byID(button.dataset.templateDelete)));
    }
    async function load() {
      const requestVersion = ++version;
      loading = true; error = ''; render();
      try {
        const result = await api('/templates');
        if (requestVersion !== version) return;
        items = result; supported = true;
      } catch (failure) {
        if (requestVersion !== version) return;
        error = failure.message.includes('404') ? 'Для шаблонов нужен обновлённый backend. Перезапустите Flowline.' : failure.message;
      } finally {
        if (requestVersion === version) { loading = false; render(); }
      }
    }
    function newDraft(type,id,name='') {
      const available = getExecutors().filter(item => item.available);
      return {...fresh(type,id,available.length === 1 ? available[0].id : ''),name};
    }
    function edit(template = null, sourceNote = '') {
      openModal('');
      const draft = template ? payload(template) : newDraft('ai',newID('template'));
      session = {draft,sourceNote,sections:new Map(),types:new Map()};
      renderEditor(session);
    }
    function rememberSections(current) {
      current.advancedOpen = $('#template-advanced').open;
      current.rawOpen = $('#template-raw').open;
      current.scrollTop = $('.template-fields').scrollTop;
      $$('[data-config-section]').forEach(details => current.sections.set(details.dataset.configSection,details.open));
    }
    function updateSummary(current) {
      for (const [key,label] of Object.entries(summaries(current.draft,current.artifactError))) {
        const field = $(`#template-${key}-summary`);
        if (field) field.textContent = label;
      }
    }
    function bindDocuments(current) {
      const draft = current.draft, raw = $('#template-artifacts'), fields = $('#template-document-fields');
      const sync = (redraw=false) => {
        raw.value = current.artifactText = JSON.stringify(draft.artifactOutputs,null,2);
        updateSummary(current);
        if (redraw) renderEditor(current);
      };
      fields.hidden = !!current.artifactError;
      raw.oninput = () => {
        current.artifactText = raw.value;
        let values;
        try { values = JSON.parse(raw.value); } catch { values = null; }
        current.artifactError = !Array.isArray(values) || !values.every(item =>
          item && typeof item === 'object' && !Array.isArray(item) &&
          ['name','key','kind','outputKey','path'].every(key => item[key] == null || typeof item[key] === 'string'));
        fields.hidden = current.artifactError;
        if (!current.artifactError) {
          draft.artifactOutputs = values;
          fields.innerHTML = documentFields(draft);
          bindDocuments(current);
        }
        updateSummary(current);
      };
      if (current.artifactError) return;
      for (const [prop,key] of [['name','docName'],['kind','docKind'],['path','docPath']]) {
        $$(`[data-doc-${prop}]`).forEach(field => {
          const item = draft.artifactOutputs[field.dataset[key]];
          field.oninput = () => { item[prop] = field.value; sync(); };
        });
      }
      $$('[data-doc-source]').forEach(field => field.onchange = () => {
        const item = draft.artifactOutputs[field.dataset.docSource];
        delete item.path;
        delete item.outputKey;
        if (field.value) item.outputKey = field.value;
        else item.path = '';
        sync(true);
      });
      $$('[data-doc-remove]').forEach(button => button.onclick = () => {
        draft.artifactOutputs.splice(Number(button.dataset.docRemove),1);
        sync(true);
      });
      $('#template-add-document').onclick = () => {
        const output = draft.outputs[0];
        (draft.artifactOutputs ||= []).push({key:newID('artifact'),name:'Документ',kind:'text',
          ...(output ? {outputKey:output.key || 'output_1'} : {path:''})});
        sync(true);
        $$('[data-doc-name]').at(-1)?.focus();
      };
    }
    function renderEditor(current) {
      if (session !== current) return;
      if (current.rendered) rememberSections(current);
      getModal().classList.add('template-modal');
      getModal().innerHTML = `${modalHeader(byID(current.draft.id) ? 'Изменить шаблон' : 'Новый шаблон')}
        <form id="template-form" novalidate aria-describedby="template-error">
          <div class="template-fields">${form(current.draft,getExecutors(),current)}</div>
          <div class="modal-actions">
            <p class="form-error" id="template-error" role="alert" tabindex="0" hidden></p>
            <button class="button secondary" type="button" data-close-modal>Отмена</button>
            <button class="button primary" id="template-save" type="submit">Сохранить шаблон</button>
          </div>
        </form>`;
      $$('[data-config-section]').forEach(details => { details.open = current.sections.get(details.dataset.configSection) || false; });
      $('#template-advanced').open = !!current.advancedOpen;
      $('#template-raw').open = !!current.rawOpen;
      $('.template-fields').scrollTop = current.scrollTop || 0;
      current.rendered = true;
      $$('[data-close-modal]').forEach(button => button.onclick = closeModal);
      const bind = (selector,key) => { const input = $(selector); if (input) input.oninput = () => { current.draft[key] = input.value; if (key === 'inputJson') updateSummary(current); }; };
      for (const [selector,key] of [['#template-name','name'],['#template-prompt','prompt'],['#template-command','command'],['#template-text','text'],['#template-json','inputJson']]) bind(selector,key);
      const executor = $('#template-executor');
      if (executor) {
        const profile = () => getExecutors().find(item => item.id === current.draft.executor);
        if (executor.tagName !== 'P') executor.onchange = () => {
          current.draft.executor = executor.value;
          chatgpt.selectProfile(current.draft,profile());
          renderEditor(current);
          $('#template-executor').focus();
        };
        if (profile()?.kind === 'chatgpt') chatgpt.bindFields(getModal(),'template',current.draft,profile(),api);
      }
      bindDocuments(current);
      const check=$('#template-check');if(check)check.onchange=()=>{if(check.checked)current.draft.checkPolicy={decisionOutputKey:'',feedbackOutputKey:''};else delete current.draft.checkPolicy;renderEditor(current);};
      $$('[data-template-check]').forEach(field=>field.onchange=()=>{current.draft.checkPolicy[field.dataset.templateCheck]=field.value;updateSummary(current);});
      $('#template-type').onchange = event => {
        rememberSections(current);
        current.rendered = false;
        current.types.set(current.draft.type,current);
        const type = event.target.value;
        session = current.types.get(type) || {
          draft:newDraft(type,current.draft.id,current.draft.name),sections:new Map(),types:current.types
        };
        renderEditor(session);
        $('#template-type').focus();
      };
      $$('[data-template-output]').forEach(input => input.oninput = () => {
        const index = Number(input.dataset.templateOutput), output = current.draft.outputs[index];
        output.name = input.value;
        const key = output.key || `output_${index+1}`;
        $$('[data-doc-source] option,[data-template-check] option').forEach(option => {
          if (option.value === key) option.textContent = output.name;
        });
        updateSummary(current);
      });
      $$('[data-template-format]').forEach(input => input.onchange = () => {
        const output = current.draft.outputs[Number(input.dataset.templateFormat)];
        if (input.value === 'json') output.format = 'json';
        else delete output.format;
        updateSummary(current);
      });
      $$('[data-template-source]').forEach(input => input.onchange = () => { current.draft.outputs[Number(input.dataset.templateSource)].source = input.value; updateSummary(current); });
      $$('[data-template-remove]').forEach(button => button.onclick = () => {
        // Persist implicit keys before removal changes the remaining output positions.
        current.draft.outputs.forEach((output,index) => { output.key ||= `output_${index+1}`; });
        current.draft.outputs.splice(Number(button.dataset.templateRemove),1);
        renderEditor(current);
      });
      const addOutput = $('#template-add-output');
      if (addOutput) addOutput.onclick = () => {
        let index = 1, name = 'result';
        while (current.draft.outputs.some(output => output.name === name)) name = `result_${index++}`;
        current.draft.outputs.push({key:newID('output'),name,...(current.draft.type === 'cmd'?{source:'stdout'}:{})});
        renderEditor(current);
        $$('[data-template-output]').at(-1)?.focus();
      };
      $('#template-form').oninput = () => { $('#template-error').hidden = true; };
      $('#template-form').onsubmit = event => { event.preventDefault(); save(current); };
    }
    async function save(current = session) {
      if (!current || current !== session || current.saving) return;
      const issues = validate(current.draft);
      if (getExecutors().some(item => item.id === current.draft.executor && item.kind === 'chatgpt') && !current.draft.chatgptModel) issues.push('Выберите модель ChatGPT.');
      if(current.artifactError)issues.push('Артефакты должны быть JSON-массивом объектов со строковыми полями.');
      const errorElement = $('#template-error');
      errorElement.hidden = !issues.length; errorElement.textContent = issues.join('\n');
      errorElement.scrollTop = 0;
      if (issues.length) {
        $$('[data-config-section]').forEach(details => {
          const field = details.dataset.configSection.slice('template-'.length);
          if (issues.some(issue => issueFields[field]?.test(issue))) {
            $('#template-advanced').open = details.open = true;
            if (field === 'documents' && current.artifactError) $('#template-raw').open = true;
          }
        });
        return;
      }
      current.saving = true;
      $$('input,textarea,select,button').forEach(control => control.disabled = true);
      try {
        const saved = await api(`/templates/${encodeURIComponent(current.draft.id)}`,{method:'PUT',body:JSON.stringify(payload(current.draft))});
        ++version; loading = false; supported = true; error = '';
        items = [saved,...items.filter(item => item.id !== saved.id)]; render();
        if (session === current) closeModal();
        onSaved?.('Шаблон сохранён');
      } catch (failure) {
        if (session === current) {
          errorElement.textContent = failure.message || 'Не удалось сохранить шаблон.';
          errorElement.hidden = false;
          errorElement.scrollTop = 0;
        }
      } finally {
        current.saving = false;
        if (session === current) $$('input,textarea,select,button').forEach(control => {
          control.disabled = control.id === 'template-chatgpt-model' && control.dataset.loaded !== 'true';
        });
      }
    }
    function remove(template) {
      if (!template) return;
      openModal(`${modalHeader('Удалить шаблон')}<p class="modal-intro">Удалить «${escape(template.name)}»? Созданные из него блоки сохранятся.</p><p class="form-error" id="template-delete-error" hidden></p><div class="modal-actions"><button class="button secondary" data-close-modal>Отмена</button><button class="button secondary danger-button" id="template-delete-confirm">Удалить</button></div>`);
      const button = $('#template-delete-confirm'), errorElement = $('#template-delete-error');
      button.onclick = async () => {
        button.disabled = true;
        try {
          await api(`/templates/${encodeURIComponent(template.id)}`,{method:'DELETE',body:'{}'});
          ++version; loading = false; items = items.filter(item => item.id !== template.id); render();
          if ($('#template-delete-confirm') === button) closeModal();
          onSaved?.('Шаблон удалён');
        } catch (failure) { errorElement.textContent = failure.message; errorElement.hidden = false; button.disabled = false; }
      };
    }
    return {
      get items() { return items; }, render, load, edit, save,
      capture(node,graph) {
        const source = promptBlock(node,graph);
        const note = node.promptSource ? (source
          ? `Инструкции скопированы из «${source.name}». В шаблон войдёт текст из поля ниже. `
          : 'Источник инструкций недоступен. Введите текст для шаблона. ') : '';
        edit(capture(node,newID('template'),graph),note+'Связи графа, привязки входов и входные документы останутся только в пайплайне.');
      },
      hydrate(templates) { supported = Array.isArray(templates); items = templates || []; render(); },
      dismiss() { session = null; },
      get editing() { return !!session; }
    };
  }
  const templates = {fresh,payload,capture,instantiate,validate,form,create};
  if (typeof module !== 'undefined' && module.exports) module.exports = templates;
  else root.FlowlineTemplates = templates;
})(globalThis);
