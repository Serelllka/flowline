'use strict';
(function(root) {
  const builtins = new Map([
    ['context', 'Контекст Git'], ['repository', 'Путь к репозиторию'], ['branch', 'Ветка'],
    ['commit', 'Коммит · SHA'], ['pull_request', 'Запрос на слияние · PR'],
    ['loop_iteration', 'Номер попытки'], ['loop_feedback', 'Замечания предыдущей попытки']
  ]);
  const identifier = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
  const artifactPath = name => `artifacts.${name}.content`;

  function choices({node, sources, tokens, artifactSources = [], pickVersion, labels}, projectArtifacts) {
    const items = [];
    const title = pin => {
      const doc = labels?.get(pin.versionId);
      return doc ? `${doc.name} · версия ${doc.version}` : pin.name;
    };
    const aliases = Object.entries(node.inputs || {});
    for (const source of sources) {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(source.nodeId) || !identifier.test(source.name)) continue;
      const alias = aliases.find(([key,ref]) => tokens.includes(key) && identifier.test(key) &&
        !builtins.has(key) && ref.nodeId === source.nodeId && ref.outputId === source.outputId)?.[0];
      const key = alias || `${source.nodeId}.${source.name}`;
      items.push({label:source.nodeName, hint:alias && alias !== source.name ? `${source.name} · ${alias}` : source.name, value:`{{${key}}}`});
    }
    for (const [key,label] of builtins) {
      if (tokens.includes(key)) items.push({label, hint:key.startsWith('loop_') ? 'Цикл' : 'Git', value:`{{${key}}}`});
    }
    // Document contents live in the appended JSON input, outside the template token namespace.
    for (const pin of node.artifactInputs || []) {
      const source = artifactSources.find(doc => doc.nodeId === pin.nodeId && doc.declarationId === pin.declarationId);
      if ((!pin.versionId && !source) || !identifier.test(pin.name)) continue;
      items.push({label:source ? `${source.nodeName} / ${source.name}` : title(pin), hint:'Документ блока', value:artifactPath(pin.name)});
    }
    for (const pin of projectArtifacts) {
      if (pin.versionId && identifier.test(pin.name)) items.push({label:title(pin), hint:'Документ проекта', value:artifactPath(pin.name)});
    }
    if (pickVersion) items.push({label:'Выбрать версию документа…', hint:'Библиотека'});
    return items;
  }

  function queryAt(field) {
    const end = field.selectionStart;
    if (end !== field.selectionEnd || field.disabled || field.readOnly) return;
    const match = /(?:^|[^\p{L}\p{N}_@])@([\p{L}\p{M}\p{N}_.-]*)$/u.exec(field.value.slice(0,end));
    if (match) return {start:end-match[1].length-1, end, query:match[1].toLowerCase()};
  }

  function bind(field, options) {
    const doc = field.ownerDocument;
    const list = doc.createElement('div');
    list.className = 'prompt-mentions';
    list.id = field.id + '-mentions';
    list.hidden = true;
    list.setAttribute('role','listbox');
    list.setAttribute('aria-label','Вставить данные');
    field.setAttribute('aria-autocomplete','list');
    field.setAttribute('aria-controls',list.id);
    field.after(list);
    let matches = [], selected = 0, range;
    let projectArtifacts = options.projectArtifacts || [], loading = false, failed = false;

    function close() {
      list.hidden = true;
      field.removeAttribute('aria-activedescendant');
      range = null;
    }

    function choose(item) {
      if (!range || field.disabled || field.readOnly || field.selectionEnd !== range.end ||
          field.selectionStart !== (range.manual ? range.start : range.end)) return close();
      const {start,end} = range, original = field.value;
      close();
      function insert(value, pin) {
        if (!field.isConnected || field.readOnly || field.disabled || field.value !== original) {
          throw Error('Инструкции изменились. Выберите документ заново.');
        }
        if (pin) (options.node.artifactInputs ||= []).push(pin);
        field.setRangeText(value,start,end,'end');
        field.dispatchEvent(new Event('input',{bubbles:true}));
        if (pin) options.render();
        const current = doc.getElementById(field.id);
        if (current?.value === field.value) {
          current.focus();
          current.setSelectionRange(start+value.length,start+value.length);
        }
      }
      if (item.value) return insert(item.value);
      const reservedNames = [...projectArtifacts,...(options.node.artifactInputs || [])].map(pin => pin.name);
      options.pickVersion(pin => insert(artifactPath(pin.name),pin),{reservedNames});
    }

    function highlight(index) {
      list.children[selected]?.setAttribute('aria-selected','false');
      selected = index;
      const row = list.children[selected];
      row.setAttribute('aria-selected','true');
      field.setAttribute('aria-activedescendant',row.id);
      row.scrollIntoView({block:'nearest'});
    }

    function draw() {
      const previous = matches[selected];
      const items = choices(options,projectArtifacts);
      matches = items.filter(item => [item.label,item.hint,item.value].some(text => text?.toLowerCase().includes(range.query)));
      list.replaceChildren();
      field.removeAttribute('aria-activedescendant');
      for (const [index,item] of matches.entries()) {
        const row = doc.createElement('div'), label = doc.createElement('span'), hint = doc.createElement('small');
        row.id = list.id + '-' + index;
        row.setAttribute('role','option');
        label.textContent = item.label;
        hint.textContent = item.hint;
        row.title = [item.label,item.hint,item.value].filter(Boolean).join(' · ');
        row.append(label,hint);
        row.onclick = () => choose(item);
        list.append(row);
      }
      if (failed || !matches.length) {
        const message = doc.createElement('small');
        message.textContent = failed ? 'Документы проекта недоступны' : loading ? 'Загрузка документов…' : 'Совпадений нет';
        list.append(message);
      }
      const opening = list.hidden;
      list.hidden = false;
      if (opening || !matches.length) list.scrollIntoView({block:'nearest'});
      if (matches.length) highlight(Math.max(0,matches.findIndex(item => previous && item.value === previous.value)));
    }

    async function show(next) {
      range = next;
      if (!range) return close();
      if (list.hidden) {
        matches = [];
        selected = 0;
      }
      if (options.loadProjectArtifacts && !loading && list.hidden) {
        loading = true;
        failed = false;
        projectArtifacts = [];
        draw();
        try { projectArtifacts = await options.loadProjectArtifacts() || []; }
        catch { failed = true; }
        loading = false;
        if (!range || !field.isConnected) return;
      }
      draw();
    }

    const update = event => show(!event.isComposing && queryAt(field));
    list.onmousedown = event => event.preventDefault();
    field.addEventListener('blur',close);
    field.addEventListener('click',update);
    field.addEventListener('input',update);
    field.addEventListener('keydown',event => {
      if (list.hidden || event.isComposing) return;
      if (event.key === 'Escape') close();
      else if (['ArrowDown','ArrowUp'].includes(event.key) && matches.length) {
        highlight((selected + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
      } else if (event.key === 'Enter' && matches.length) choose(matches[selected]);
      else {
        if (['Tab','ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)) close();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    });

    return () => {
      if (field.disabled || field.readOnly) return;
      field.focus();
      return show(queryAt(field) || {start:field.selectionStart,end:field.selectionEnd,query:'',manual:true});
    };
  }

  if (typeof module !== 'undefined') module.exports = {bind};
  else root.FlowlineMentions = {bind};
})(globalThis);
