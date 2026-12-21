'use strict';
(function(root) {
  const graph = typeof module !== 'undefined' && module.exports ? require('./graph.js') : root.FlowlineGraph;
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const inputDrafts = new WeakMap();
  const validationError = node => inputDrafts.get(node)?.error || '';
  const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

  function parseInputs(text) {
    const inputs = JSON.parse(text);
    if (!Array.isArray(inputs)) throw Error('Входы документов должны быть массивом.');
    const names = new Set();
    for (const input of inputs) {
      if (!input || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.name) || names.has(input.name)) throw Error('Имена входов должны быть уникальными.');
      names.add(input.name);
      if (input.versionId ? (input.nodeId || input.declarationId) : !(input.nodeId && input.declarationId)) throw Error('Выберите версию или документ блока.');
    }
    return inputs;
  }

  function outputOptions(outputs, selected, placeholder) {
    return option('', placeholder, !selected) + (selected && !outputs.some(output => output.id === selected)
      ? option(selected, 'Результат недоступен', true) : '') + outputs.map(output => option(output.id, output.name, output.id === selected)).join('');
  }

  function summary(node,sources = []) {
    const inputs = node.artifactInputs || [], declarations = node.artifactOutputs || [], outputs = node.outputs || [];
    const rawError = validationError(node);
    const missingSource = inputs.some(input => !input.versionId && !sources.some(source => source.nodeId === input.nodeId && source.declarationId === input.declarationId));
    const invalidDeclaration = declarations.some(item => !item.name?.trim() || !['text','markdown','json'].includes(item.kind) ||
      (item.outputId ? !outputs.some(output => output.id === item.outputId) : !item.path?.trim()));
    const invalidCheck = !!node.checkPolicy && (node.checkPolicy.decisionOutputId === node.checkPolicy.feedbackOutputId ||
      ['decisionOutputId','feedbackOutputId'].some(key => !outputs.some(output => output.id === node.checkPolicy[key])));
    const count = inputs.length + declarations.length;
    const error = rawError ? 'исправьте JSON' : missingSource ? 'источник недоступен' : invalidDeclaration ? 'проверьте настройки' : '';
    return {count,invalidCheck,invalidDeclaration,missingSource,error,label:error ? `${count} · ${error}` : String(count)};
  }

  function parts(node, {sources = [], loop, labels = new Map()} = {}) {
    const type = graph.executionType(node);
    if (type === 'condition') return {};
    const inputs = node.artifactInputs || [], declarations = node.artifactOutputs || [], outputs = node.outputs || [];
    const rawDraft = inputDrafts.get(node), rawError = validationError(node);
    const {invalidCheck} = summary(node,sources);
    const rows = inputs.map((input, index) => {
      const source = sources.find(source => source.nodeId === input.nodeId && source.declarationId === input.declarationId);
      const doc = labels.get(input.versionId);
      const missing = !input.versionId && !source;
      const title = input.versionId ? (doc ? `${doc.name} · версия ${doc.version}` : input.name) :
        source ? `${source.nodeName} / ${source.name}` : 'Источник недоступен — проверьте связи';
      return `<div class="input-binding"><span><strong${input.versionId ? ` data-document-pin="${index}"` : ''}${missing ? ' class="form-error"' : ''}>${esc(title)}</strong>
        <small>artifacts.${esc(input.name)}.content</small></span><button type="button" class="icon-button" data-document-remove="${index}" aria-label="Удалить документ">×</button></div>`;
    }).join('');
    const bindings = type === 'text' ? '' : `${rows}
      <div class="document-picker">
        ${sources.length ? `<div class="input-binding"><select class="select-input" id="document-source" aria-label="Документ из блока">${option('', 'Документ из блока…', true)}${sources.map((source,index) => option(index, `${source.nodeName} / ${source.name}`, false)).join('')}</select><button type="button" class="inline-action" id="add-document-input" disabled>Добавить</button></div>` : ''}
      </div>`;
    const library = type === 'text' ? '' : '<button type="button" class="inline-action" id="pick-artifact-input" title="Закрепить версию из библиотеки">+ Документ</button>';
    const raw = type === 'text' || (!inputs.length && !rawDraft) ? '' : `<details class="config-section" data-config-section="document-json"${rawError ? ' open data-config-error="true"' : ''}>
      <summary>Привязки документов · JSON</summary><textarea class="input json-input code-input" id="node-artifact-inputs" aria-label="JSON привязок документов" spellcheck="false">${esc(rawDraft?.text ?? JSON.stringify(inputs,null,2))}</textarea>
      <p class="form-error" id="artifact-input-error"${rawError ? '' : ' hidden'}>${esc(rawError)}</p></details>`;
    const publications = declarations.map((item,index) => {
      const unknownKind = !['text','markdown','json'].includes(item.kind);
      const missingOutput = item.outputId && !outputs.some(output => output.id === item.outputId);
      return `<div class="artifact-declaration" data-declaration="${index}"><label class="field-label">Название документа<input class="input" data-declaration-name value="${esc(item.name)}"></label><label class="field-label">Формат<select class="select-input" data-declaration-kind${unknownKind ? ' aria-invalid="true"' : ''}>${unknownKind ? option(item.kind, `Неизвестный формат: ${item.kind || 'не задан'}`, true) : ''}${[['text','Текст'],['markdown','Markdown'],['json','JSON']].map(([value,label]) => option(value,label,item.kind===value)).join('')}</select></label><label class="field-label">Содержимое документа<select class="select-input" data-declaration-output${missingOutput ? ' aria-invalid="true"' : ''}>${outputOptions(outputs,item.outputId,'Файл из рабочего дерева')}</select></label>${item.outputId ? '' : `<label class="field-label">Путь к файлу<input class="input" data-declaration-path placeholder="docs/spec.md" value="${esc(item.path || '')}"></label>`}<button type="button" class="icon-button" data-declaration-remove aria-label="Удалить публикацию документа">×</button></div>`;
    }).join('');
    const legacy = loop?.endNodeId === node.id && !!loop;
    const check = type !== 'ai' || (legacy && !node.checkPolicy) ? '' : `<div data-check-settings>
      <label class="check-toggle"><input type="checkbox" id="check-policy-enabled" ${node.checkPolicy ? 'checked' : ''}>Возвращать решение и замечания</label>
      ${node.checkPolicy ? `<div class="field"><p class="field-help">Решение — JSON с полем result (true или false). Для ветвления подключите «Условие».</p>
        ${[['decision','Решение'],['feedback','Замечания']].map(([key,label]) => `<label class="field-label">${label}<select class="select-input" data-check-field="${key}OutputId"${!outputs.some(output => output.id === node.checkPolicy[key+'OutputId']) ? ' aria-invalid="true"' : ''}>${outputOptions(outputs,node.checkPolicy[key+'OutputId'],'Выберите результат')}</select></label>`).join('')}
        ${invalidCheck ? '<p class="form-error">Выберите два разных результата.</p>' : ''}</div>` : ''}
    </div>`;
    const publish = '<button type="button" class="inline-action" id="add-artifact-output">+ Создать документ</button>';
    return {bindings,library,raw,publications,publish,check};
  }

  function bind(panel,node,{changed,render,newID,pickVersion,sources = []}) {
    const save = () => { changed(); render(); };
    const input = panel.querySelector('#node-artifact-inputs');
    if (input) {
      const updateDraft = () => {
        let error = '';
        try { node.artifactInputs = parseInputs(input.value); }
        catch (cause) { error = cause.message; }
        inputDrafts.set(node,{text:input.value,error});
        const field = panel.querySelector('#artifact-input-error');
        field.hidden = !error;
        field.textContent = error;
        return !error;
      };
      input.oninput = () => { updateDraft(); changed(); };
      input.onchange = () => { if (updateDraft()) save(); };
    }
    panel.querySelectorAll('[data-document-remove]').forEach(button => {
      button.onclick = () => {
        if (validationError(node)) return;
        node.artifactInputs.splice(Number(button.dataset.documentRemove),1);
        inputDrafts.delete(node);
        save();
      };
    });
    const sourceSelect = panel.querySelector('#document-source'), addInput = panel.querySelector('#add-document-input');
    if (sourceSelect && addInput) {
      sourceSelect.onchange = () => { addInput.disabled = sourceSelect.value === ''; };
      addInput.onclick = () => {
        if (validationError(node)) return;
        const source = sourceSelect.value === '' ? null : sources[Number(sourceSelect.value)];
        if (!source) return;
        const names = new Set((node.artifactInputs || []).map(item => item.name));
        const base = /^[A-Za-z_][A-Za-z0-9_]*$/.test(source.name) ? source.name : 'document';
        let name = base, suffix = 2;
        while (names.has(name)) name = `${base}_${suffix++}`;
        (node.artifactInputs ||= []).push({name,nodeId:source.nodeId,declarationId:source.declarationId});
        inputDrafts.delete(node);
        save();
      };
    }
    panel.querySelectorAll('[data-declaration]').forEach(row => {
      const index = Number(row.dataset.declaration), item = node.artifactOutputs[index];
      row.querySelector('[data-declaration-name]').oninput = e => { item.name = e.target.value; changed(); };
      row.querySelector('[data-declaration-kind]').onchange = e => { item.kind = e.target.value; save(); };
      row.querySelector('[data-declaration-output]').onchange = e => {
        delete item.path;
        delete item.outputId;
        if (e.target.value) item.outputId = e.target.value;
        else item.path = '';
        save();
      };
      const path = row.querySelector('[data-declaration-path]');
      if (path) path.oninput = e => { item.path = e.target.value; changed(); };
      row.querySelector('[data-declaration-remove]').onclick = () => { node.artifactOutputs.splice(index,1); save(); };
    });
    const pick = panel.querySelector('#pick-artifact-input');
    if (pick) pick.onclick = () => pickVersion?.(pin => {
      if (validationError(node)) throw Error('Сначала исправьте JSON привязок документов.');
      if ((node.artifactInputs || []).some(item => item.name === pin.name)) throw Error('Имя входа уже используется.');
      (node.artifactInputs ||= []).push(pin);
      inputDrafts.delete(node);
      save();
    }, {reservedNames:(node.artifactInputs || []).map(item => item.name)});
    const add = panel.querySelector('#add-artifact-output');
    if (add) add.onclick = () => {
      (node.artifactOutputs ||= []).push({id:newID('declaration'),name:'Документ',kind:'text',...(node.outputs?.[0] ? {outputId:node.outputs[0].id} : {path:''})});
      save();
    };
    const enabled = panel.querySelector('#check-policy-enabled');
    if (enabled) enabled.onchange = () => {
      if (enabled.checked) node.checkPolicy = {decisionOutputId:'',feedbackOutputId:''};
      else delete node.checkPolicy;
      save();
    };
    panel.querySelectorAll('[data-check-field]').forEach(field => {
      field.onchange = () => { node.checkPolicy[field.dataset.checkField] = field.value; save(); };
    });
  }
  const exported = {parts,bind,summary,parseInputs,validationError};
  if (typeof module !== 'undefined') module.exports = exported;
  else root.FlowlineNodeArtifacts = exported;
})(globalThis);
