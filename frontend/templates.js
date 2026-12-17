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
      outputs:(template.outputs || []).map(output => ({...(output.key ? {key:output.key} : {}),name:output.name,...(cmd ? {source:output.source || output.name} : {})})),
      ...(template.artifactOutputs?.length ? {artifactOutputs:template.artifactOutputs.map(item=>({key:item.key,name:item.name,kind:item.kind,...(item.outputKey?{outputKey:item.outputKey}:{path:item.path})}))} : {}),
      ...(template.checkPolicy ? {checkPolicy:{decisionOutputKey:template.checkPolicy.decisionOutputKey,feedbackOutputKey:template.checkPolicy.feedbackOutputKey}} : {})
    };
  }
  function capture(node, id) {
    if (node.type === 'condition') throw new Error('Шаблоны блока «Условие» пока не поддерживаются.');
    const keys = new Map((node.outputs || []).map((output,index)=>[output.id,`output_${index+1}`]));
    const portable={...node,id,type:['cmd','text'].includes(node.type) ? node.type : 'ai',outputs:(node.outputs || []).map(output=>({...output,key:keys.get(output.id)}))};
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
    if (template.type === 'ai' && (!template.executor?.trim() || !template.prompt?.trim())) issues.push('Выберите исполнителя и задайте промпт.');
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
    for(const declaration of template.artifactOutputs || []){if(!declaration.key || declarationKeys.has(declaration.key) || !declaration.name?.trim() || !['text','markdown','json'].includes(declaration.kind) || (!!declaration.outputKey===!!declaration.path) || (declaration.outputKey&&!outputKeys.has(declaration.outputKey)))issues.push('Проверьте ключи, формат и источники артефактов.');declarationKeys.add(declaration.key);}
    return [...new Set(issues)];
  }
  function section(key, title, summary, content) {
    return `<details class="config-section" data-config-section="template-${key}"><summary><span>${title}</span><span class="config-summary">${escape(summary)}</span></summary>${content}</details>`;
  }
  function form(template, executors) {
    const cmd = template.type === 'cmd', text = template.type === 'text';
    const missing = template.executor && !executors.some(item => item.id === template.executor);
    return `<div class="field"><label class="field-label" for="template-name">Название</label><input class="input" id="template-name" maxlength="200" required placeholder="Например, Разработчик" value="${escape(template.name)}"></div>
      <div class="field"><label class="field-label" for="template-type">Тип блока</label><select class="select-input" id="template-type">${Object.entries(typeLabels).map(([type,label]) => `<option value="${type}" ${template.type === type ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      ${text ? `<div class="field"><label class="field-label" for="template-text">Текст</label><textarea class="input prompt-input" id="template-text" spellcheck="false">${escape(template.text)}</textarea></div>` : cmd ? `<div class="field"><label class="field-label" for="template-command">Скрипт CMD · Bash</label><textarea class="input prompt-input code-input" id="template-command" spellcheck="false">${escape(template.command)}</textarea></div>` : `<div class="field"><label class="field-label" for="template-executor">Исполнитель AI</label><select class="select-input" id="template-executor"><option value="">Выберите исполнителя</option>${missing ? `<option selected value="${escape(template.executor)}">${escape(template.executor)} · недоступен</option>` : ''}${executors.map(item => `<option value="${escape(item.id)}" ${item.id === template.executor ? 'selected' : ''}>${escape(item.name)}${item.available ? '' : ' · недоступен'}</option>`).join('')}</select></div>${chatgpt.fields('template',template,executors.find(item=>item.id===template.executor))}<div class="field"><label class="field-label" for="template-prompt">Инструкции</label><textarea class="input prompt-input" id="template-prompt" spellcheck="false">${escape(template.prompt)}</textarea></div>`}
      ${text ? '' : section('inputs','Данные для блока', /^\{\s*\}$/.test((template.inputJson ?? '{}').trim()) ? 'Не заданы' : 'JSON настроен', `<div class="field"><label class="field-label" for="template-json">JSON</label><textarea class="input json-input code-input" id="template-json" spellcheck="false">${escape(template.inputJson ?? '{}')}</textarea></div>`)}
      ${section('outputs','Результаты',`${(template.outputs || []).length}`, `<div class="field"><div class="field-label">Имена результатов</div>${(template.outputs || []).map((output,index) => `<div class="output-row">${cmd ? `<select class="select-input" data-template-source="${index}" aria-label="Источник результата">${streams.map(source => `<option value="${source}" ${(output.source || output.name) === source ? 'selected' : ''}>${source}</option>`).join('')}</select>` : ''}<input class="input" data-template-output="${index}" aria-label="Имя результата" maxlength="80" value="${escape(output.name)}">${text ? '' : `<button class="icon-button" type="button" data-template-remove="${index}" aria-label="Удалить выход ${escape(output.name)}">×</button>`}</div>`).join('')}${text ? '' : '<button class="button secondary" id="template-add-output" type="button">+ Добавить результат</button>'}</div>`)}`;
  }

  function advancedForm(template, artifactText) {
    return section('documents','Документы',`${(template.artifactOutputs || []).length}`, `<div class="field"><label class="field-label" for="template-artifacts">Конфигурация документов · JSON</label><textarea class="input json-input code-input" id="template-artifacts" spellcheck="false">${escape(artifactText ?? JSON.stringify(template.artifactOutputs || [],null,2))}</textarea><small>Ключи результатов: ${(template.outputs||[]).map((item,index)=>escape(`${item.key || `output_${index+1}`}: ${item.name}`)).join(' · ')}</small></div>`) + (template.type==='ai' ? section('check','Проверка результата',template.checkPolicy ? 'Настроена' : 'Выключена', `<div class="field"><label><input type="checkbox" id="template-check" ${template.checkPolicy?'checked':''}> Проверяющий блок</label></div>${template.checkPolicy?['decisionOutputKey','feedbackOutputKey'].map(key=>`<div class="field"><label class="field-label" for="template-check-${key}">${key==='decisionOutputKey'?'Решение':'Обратная связь'}</label><select class="select-input" id="template-check-${key}" data-template-check="${key}"><option value="">Выберите результат</option>${(template.outputs||[]).map((output,index)=>`<option value="${escape(output.key || `output_${index+1}`)}" ${template.checkPolicy[key]===(output.key || `output_${index+1}`)?'selected':''}>${escape(output.name)}</option>`).join('')}</select></div>`).join(''):''}`) : '');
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
    function edit(template = null) {
      const executor = getExecutors().find(item => item.available)?.id || getExecutors()[0]?.id || '';
      openModal('');
      session = {draft:template ? payload(template) : fresh('ai',newID('template'),executor),saving:false,sections:new Map()};
      renderEditor(session);
    }
    function renderEditor(current) {
      if (session !== current) return;
      if (current.rendered) $$('[data-config-section]').forEach(details => current.sections.set(details.dataset.configSection,details.open));
      getModal().classList.add('template-modal');
      getModal().innerHTML = `${modalHeader(byID(current.draft.id) ? 'Изменить шаблон' : 'Новый шаблон')}<form id="template-form">${form(current.draft,getExecutors())}${advancedForm(current.draft,current.artifactText)}<p class="form-error" id="template-error" role="alert" ${current.issues?.length ? '' : 'hidden'}>${escape((current.issues || []).join('\n'))}</p><div class="modal-actions"><button class="button secondary" type="button" data-close-modal>Отмена</button><button class="button primary" id="template-save" type="submit">Сохранить шаблон</button></div></form>`;
      $$('[data-config-section]').forEach(details => { details.open = current.sections.get(details.dataset.configSection) || false; });
      current.rendered = true;
      $$('[data-close-modal]').forEach(button => button.onclick = closeModal);
      const bind = (selector,key) => { const input = $(selector); if (input) input.oninput = () => { current.draft[key] = input.value; }; };
      for (const [selector,key] of [['#template-name','name'],['#template-prompt','prompt'],['#template-command','command'],['#template-text','text'],['#template-json','inputJson']]) bind(selector,key);
      const executor = $('#template-executor');
      if (executor) {
        const profile = () => getExecutors().find(item => item.id === current.draft.executor);
        executor.onchange = () => {
          current.draft.executor = executor.value;
          chatgpt.selectProfile(current.draft,profile());
          renderEditor(current);
          $('#template-executor').focus();
        };
        if (profile()?.kind === 'chatgpt') chatgpt.bindFields(getModal(),'template',current.draft,profile(),api);
      }
      const declarationInput=$('#template-artifacts');
      if(declarationInput)declarationInput.oninput=()=>{current.artifactText=declarationInput.value;try{const parsed=JSON.parse(declarationInput.value);if(!Array.isArray(parsed))throw Error();current.draft.artifactOutputs=parsed;current.artifactError=false;}catch{current.artifactError=true;}};
      const check=$('#template-check');if(check)check.onchange=()=>{if(check.checked)current.draft.checkPolicy={decisionOutputKey:'',feedbackOutputKey:''};else delete current.draft.checkPolicy;renderEditor(current);};
      $$('[data-template-check]').forEach(field=>field.onchange=()=>{current.draft.checkPolicy[field.dataset.templateCheck]=field.value;});
      $('#template-type').onchange = event => {
        const next = fresh(event.target.value,current.draft.id,getExecutors().find(item => item.available)?.id || getExecutors()[0]?.id || '');
        current.draft = {...next,name:current.draft.name,inputJson:next.type === 'text' ? '{}' : current.draft.inputJson};
        delete current.artifactText; delete current.artifactError; delete current.issues;
        renderEditor(current);
        $('#template-type').focus();
      };
      $$('[data-template-output]').forEach(input => input.oninput = () => { current.draft.outputs[Number(input.dataset.templateOutput)].name = input.value; });
      $$('[data-template-source]').forEach(input => input.onchange = () => { current.draft.outputs[Number(input.dataset.templateSource)].source = input.value; });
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
      $('#template-form').onsubmit = event => { event.preventDefault(); save(current); };
    }
    async function save(current = session) {
      if (!current || current !== session || current.saving) return;
      const issues = validate(current.draft);
      if (getExecutors().some(item => item.id === current.draft.executor && item.kind === 'chatgpt') && !current.draft.chatgptModel) issues.push('Выберите модель ChatGPT.');
      if(current.artifactError)issues.push('Артефакты должны быть JSON-массивом.');
      current.issues = issues;
      const errorElement = $('#template-error');
      errorElement.hidden = !issues.length; errorElement.textContent = issues.join('\n');
      if (issues.length) {
        const related = {
          'template-inputs': /Входные данные/,
          'template-outputs': /выход|источник stdout/i,
          'template-documents': /артефакт/i,
          'template-check': /решения и обратной связи/
        };
        $$('[data-config-section]').forEach(details => {
          if (issues.some(issue => related[details.dataset.configSection]?.test(issue))) details.open = true;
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
        if (session === current) { errorElement.textContent = failure.message; errorElement.hidden = false; }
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
      capture(node) { edit(capture(node,newID('template'))); },
      hydrate(templates) { supported = Array.isArray(templates); items = templates || []; render(); },
      dismiss() { session = null; },
      get editing() { return !!session; }
    };
  }
  const templates = {fresh,payload,capture,instantiate,validate,form,create};
  if (typeof module !== 'undefined' && module.exports) module.exports = templates;
  else root.FlowlineTemplates = templates;
})(globalThis);
