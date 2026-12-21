'use strict';
(function(root) {
  const graph=typeof module!=='undefined' && module.exports ? require('./graph.js') : root.FlowlineGraph;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function runLabel(run) {
    const date=new Date(run.createdAt);
    return [run.pipelineName || run.snapshot?.name || 'Запуск',Number.isNaN(date.getTime())?'':date.toLocaleString('ru-RU')].filter(Boolean).join(' · ');
  }
  function mergeOverrides(base={}, updates={}) {
    const merged=JSON.parse(JSON.stringify(base || {}));
    merged.nodes ||= {};
    for(const [id,override] of Object.entries(updates.nodes || {})) merged.nodes[id]={...(merged.nodes[id] || {}),...override};
    if(updates.projectContextRevisionId)merged.projectContextRevisionId=updates.projectContextRevisionId;
    return merged;
  }
  function effectivePrompt(run,node,attempt) {
    const override=run.continuationOverrides?.nodes?.[node.id];
    if(override && Object.hasOwn(override,'prompt'))return override.prompt;
    if(!node.promptSource)return node.prompt ?? '';
    const source=run.snapshot?.nodes.find(item=>item.id===node.promptSource.nodeId);
    const output=source?.outputs?.find(item=>item.id===node.promptSource.outputId);
    if(!output)return '';
    try {
      const raw=attempt?.inputJsonText ?? attempt?.inputJson;
      const input=typeof raw==='string'?JSON.parse(raw):raw;
      const value=input?.predecessors?.[source.id]?.[output.name] ?? attempt?.inputs?.[`${source.id}.${output.name}`];
      return typeof value==='string'?value:'';
    } catch { return ''; }
  }
  async function sourceAttempt(run,nodeId,attempt,api) {
    const visited=new Set();
    while(attempt?.inheritedFrom) {
      const origin=attempt.inheritedFrom;
      const key=JSON.stringify([origin.runId,origin.nodeId,origin.attemptId]);
      if(!origin.runId || !origin.nodeId || !origin.attemptId || visited.has(key))throw Error('Не удалось разрешить источник попытки.');
      visited.add(key);
      run=await api(`/runs/${encodeURIComponent(origin.runId)}`);
      if(run.id!==origin.runId)throw Error('Исходный запуск не совпадает с запросом.');
      nodeId=origin.nodeId;
      attempt=[run.nodes?.[nodeId],...(run.attempts?.[nodeId] || [])].find(item=>item?.attemptId===origin.attemptId);
      if(!attempt)throw Error('Исходная попытка недоступна.');
    }
    if(!attempt?.inputCheckpointId)throw Error('У исходной попытки нет входной точки продолжения.');
    return {run,nodeId,attempt};
  }
  function request(run,nodeId,attempt,values={}) {
    const checkpointId=attempt?.inputCheckpointId || run.checkpointId;
    if(!checkpointId)throw Error('У этого запуска нет сохранённой точки продолжения.');
    if(!nodeId)throw Error('Выберите начальный блок.');
    const override={};if(values.promptEnabled)override.prompt=values.prompt;if(values.inputEnabled){const parsed=JSON.parse(values.inputJson);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('JSON-вход должен быть объектом.');override.inputJson=values.inputJson;}if(values.artifactsEnabled){const parsed=JSON.parse(values.artifactInputs);if(!Array.isArray(parsed))throw Error('Артефакты должны быть массивом.');override.artifactInputs=parsed;}
    return {checkpointId,startNodeId:nodeId,overrides:mergeOverrides(values.baseOverrides,{nodes:Object.keys(override).length?{[nodeId]:override}:{},...(values.projectContextRevisionId?{projectContextRevisionId:values.projectContextRevisionId}:{})})};
  }
  function create({api,openModal,closeModal,modalHeader,getModal,newID,onCreated,statusNames={},formatTime=value=>value}) {
    let session=null;
    const error=failure=>{const el=getModal().querySelector('[data-continuation-error]');if(el)el.textContent=failure.message;};
    async function open(run,nodeId,attempt,configuration=run) {
      if(attempt?.inheritedFrom) {
        const pending={};
        openModal(`${modalHeader('Унаследованная попытка')}<p data-continuation-error class="form-error"></p><p>${esc(runLabel(configuration))}. Продолжение будет создано из входной точки исходной попытки с сохранением изменений выбранной конфигурации.</p><button class="button primary" data-source-attempt>Продолжить из исходной попытки</button>`);
        session=pending;
        getModal().querySelector('[data-source-attempt]').onclick=async()=>{try{const source=await sourceAttempt(run,nodeId,attempt,api);if(session!==pending)return;await open(source.run,source.nodeId,source.attempt,configuration);}catch(failure){if(session===pending)error(failure);}};
        return;
      }
      const snapshotNode=configuration.snapshot?.nodes.find(item=>item.id===nodeId);if(!snapshotNode)throw Error('Выберите блок для продолжения.');
      const node={...snapshotNode,...(configuration.continuationOverrides?.nodes?.[nodeId] || {})};
      const executionType=graph.executionType(node);
      const current={run,nodeId,attempt,requestId:newID('continuation'),preview:null,payload:null,revision:0};
      openModal(`${modalHeader('Продолжить с блока '+node.name)}<form data-continuation-form><p class="form-error" data-continuation-error role="alert"></p><p>${esc(runLabel(configuration))}</p><details class="config-section"><summary>Метаданные запуска</summary><p>Исходный запуск: ${esc(run.id)} · входная точка: ${esc(attempt?.inputCheckpointId || run.checkpointId)}</p>${configuration.id!==run.id?`<p>Конфигурация продолжения: ${esc(configuration.id)}. Родитель нового запуска: ${esc(run.id)}.</p>`:''}</details>${executionType==='ai'?'<label><input type="checkbox" data-override-prompt> Изменить инструкции</label><div data-editor-prompt hidden><textarea class="input prompt-input" aria-label="Инструкции" data-continuation-prompt>'+esc(effectivePrompt(configuration,node,attempt))+'</textarea></div>':''}${['ai','cmd'].includes(executionType)?`<label><input type="checkbox" data-override-input> Изменить данные блока</label><div data-editor-input hidden><textarea class="input json-input" aria-label="JSON-вход" data-continuation-input>${esc(node.inputJson ?? '{}')}</textarea></div><details class="config-section"><summary>Документы · дополнительно</summary><label><input type="checkbox" data-override-artifacts> Заменить привязки документов</label><div data-editor-artifacts hidden><textarea class="input json-input" aria-label="Привязки документов в JSON" data-continuation-artifacts>${esc(JSON.stringify(node.artifactInputs || [],null,2))}</textarea></div></details>`:''}
        <div class="continuation-context">
          <label class="field-label" for="continuation-context-choice">Контекст проекта</label>
          <select class="select-input" id="continuation-context-choice" data-context-choice>
            <option value="saved" selected>Сохранённая версия</option>
            <option value="current">Текущая версия проекта</option>
            <option value="manual">По ID версии</option>
          </select>
          <p data-context-status role="status"></p>
          <div data-manual-context hidden>
            <label class="field-label" for="continuation-context-id">ID версии</label>
            <input class="input" id="continuation-context-id" data-continuation-context disabled>
          </div>
        </div>
        <div data-continuation-preview></div><div class="modal-actions"><button class="button secondary" type="submit">Предпросмотр продолжения</button><button class="button primary" type="button" data-continuation-create disabled>Создать продолжение</button></div></form>`);
      session=current;
      const modal=getModal(),field=name=>modal.querySelector(`[data-${name}]`),value=name=>field(name)?.value,checked=name=>!!field(name)?.checked;
      field('continuation-form').oninput=()=>{current.revision++;current.preview=null;field('continuation-create').disabled=true;field('continuation-preview').textContent='';field('continuation-error').textContent='';};
      for(const name of ['prompt','input','artifacts']) {
        const toggle=field(`override-${name}`),editor=field(`editor-${name}`);
        if(toggle && editor){editor.hidden=!toggle.checked;toggle.onchange=()=>{editor.hidden=!toggle.checked;field('continuation-form').oninput();};}
      }
      const manual=field('continuation-context');
      let contextMode='saved',contextRequest=0,contextLoading=false,contextFailure='',currentRevision='';
      manual.disabled=field('manual-context').hidden=true;
      function selectedContext() {
        if(contextMode==='saved')return;
        if(contextMode==='manual') {
          const id=manual.value.trim();
          if(!id)throw Error('Укажите ID версии контекста.');
          return id;
        }
        if(contextLoading)throw Error('Дождитесь загрузки контекста проекта.');
        if(!currentRevision)throw Error(contextFailure || 'Не удалось определить версию контекста.');
        return currentRevision;
      }
      field('context-choice').onchange=async event=>{
        const token=++contextRequest;
        field('continuation-form').oninput();
        contextMode=event.target.value;
        manual.disabled=field('manual-context').hidden=contextMode!=='manual';
        manual.value='';
        contextLoading=false;contextFailure='';currentRevision='';field('context-status').textContent='';
        if(contextMode!=='current')return;
        contextLoading=true;field('context-status').textContent='Загрузка…';
        try {
          const repositoryId=configuration.context?.repository?.id || run.context?.repository?.id;
          if(!repositoryId)throw Error('Репозиторий этого запуска недоступен.');
          const revision=await api(`/repositories/${encodeURIComponent(repositoryId)}/project-context`);
          if(session!==current || token!==contextRequest)return;
          if(!revision.id)throw Error('У проекта нет сохранённой версии контекста.');
          currentRevision=revision.id;
          field('context-status').textContent=`Версия ${revision.revision}`;
        } catch(failure) {if(session===current && token===contextRequest){contextFailure=failure.message;error(failure);field('context-status').textContent='Не удалось загрузить контекст.';}}
        finally {if(session===current && token===contextRequest)contextLoading=false;}
      };
      field('continuation-form').onsubmit=async event=>{
        event.preventDefault();
        field('continuation-form').oninput();
        const revision=current.revision;
        try {
          const payload=request(run,nodeId,attempt,{
            baseOverrides:configuration.id!==run.id ? configuration.continuationOverrides : undefined,
            promptEnabled:checked('override-prompt'),prompt:value('continuation-prompt'),
            inputEnabled:checked('override-input'),inputJson:value('continuation-input'),
            artifactsEnabled:checked('override-artifacts'),artifactInputs:value('continuation-artifacts'),
            projectContextRevisionId:selectedContext()
          });
          const preview=await api(`/runs/${encodeURIComponent(run.id)}/continuation-preview`,{method:'POST',body:JSON.stringify(payload)});
          if(session!==current || revision!==current.revision)return;
          const nodes=run.snapshot.nodes;
          if(preview.errors?.length) {
            field('continuation-preview').innerHTML=preview.errors.map(message=>{
              const block=nodes.find(item=>message===`Изменение общего контекста требует пересчитать блок ${item.id}`);
              const reason=block?.name
                ? `С новым контекстом нужно повторно выполнить блок «${block.name}». Чтобы продолжить с блока «${node.name}», выберите «Сохранённая версия» в поле «Контекст проекта».`
                : message;
              return `<p class="form-error" role="alert">${esc(reason)}</p>`;
            }).join('');
            return;
          }
          current.payload=payload;
          current.preview=preview;
          const names=ids=>(ids||[]).map(id=>nodes.find(item=>item.id===id)?.name || id).join(', ') || '—';
          field('continuation-preview').innerHTML=`<p>Повторить: ${esc(names(preview.rerunNodeIds))}</p><p>Использовать результаты: ${esc(names(preview.reusedNodeIds))}</p>`;
          field('continuation-create').disabled=false;
        } catch(failure) {
          if(session===current && revision===current.revision)error(failure);
        }
      };
      field('continuation-create').onclick=async()=>{if(!current.preview || current.preview.errors?.length || session!==current)return;field('continuation-create').disabled=true;try{const child=await api(`/runs/${encodeURIComponent(run.id)}/continue`,{method:'POST',body:JSON.stringify({...current.payload,previewHash:current.preview.hash,requestId:current.requestId})});if(session!==current)return;closeModal();onCreated(child);}catch(failure){if(session===current){error(failure);field('continuation-create').disabled=false;}}};
    }
    async function comparisonNodes(id) {
      try {
        const run=await api(`/runs/${encodeURIComponent(id)}`);
        return new Map(run.snapshot.nodes.map(node=>[node.id,node.name]));
      } catch {
        // A missing snapshot must not hide the differences already returned by the server.
        return null;
      }
    }
    function comparisonChange(change,sides) {
      const match=/^nodes\/([^/]+)(?:\/(.*))?$/.exec(change.path);
      const id=match?.[1],status=change.path==='status' || match?.[2]==='status';
      const names=sides.map(side=>side.nodes?.get(id));
      const block=id ? [...new Set(names.filter(Boolean))].join(' → ') || 'Блок без названия' : '';
      const raw=value=>typeof value==='string' ? value : JSON.stringify(value,null,2);
      const values=sides.map(({key,role,nodes},index)=>{
        const value=change[key],missing=id && nodes && !nodes.has(id);
        const label=missing ? 'Блок отсутствует' : names[index];
        const text=status && typeof value==='string' && Object.hasOwn(statusNames,value) ? statusNames[value] : raw(value);
        return {text,html:`<section><strong>${esc(role)}</strong>${label?`<small>${esc(label)}</small>`:''}${missing?'':`<pre>${esc(text)}</pre>`}</section>`};
      });
      const heading=[block,change.kind || 'Изменение',status ? values.map(item=>item.text).join(' → ') : ''].filter(Boolean).join(' · ');
      const rawValues=status || (id && sides.some(side=>side.nodes && !side.nodes.has(id))) ?
        `<div class="comparison-values">${sides.map(side=>`<pre>${esc(JSON.stringify(change[side.key],null,2))}</pre>`).join('')}</div>` : '';
      return `<details class="comparison-change"><summary>${esc(heading)}</summary>
        <div class="comparison-values">${values.map(item=>item.html).join('')}</div>
        <details class="config-section"><summary>Технические подробности</summary><code>${esc(change.path)}</code>${rawValues}</details></details>`;
    }
    async function compare(left,right) {
      const pending={};
      session=pending;
      const result=await api(`/runs/compare?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`);
      if(session!==pending)return;
      const changes=result.changes || [];
      const sides=[{key:'left',id:left,role:'Запуск 1'},{key:'right',id:right,role:'Запуск 2'}];
      if(result.right?.parentRunId===left)[sides[0].role,sides[1].role]=['Исходный запуск','Продолжение'];
      else if(result.left?.parentRunId===right)[sides[0].role,sides[1].role]=['Продолжение','Исходный запуск'];
      const needsNodes=changes.some(change=>change.path?.startsWith('nodes/'));
      if(needsNodes)await Promise.all(sides.map(async side=>{side.nodes=await comparisonNodes(side.id);}));
      if(session!==pending)return;
      const headings=sides.map(({key,role})=>{
        const run=result[key];
        return `<section><strong>${role}</strong><p>${esc(run?.pipelineName || 'Запуск')}</p><small>${esc(formatTime(run?.createdAt))}</small></section>`;
      }).join('');
      const warning=needsNodes && sides.some(side=>!side.nodes) ? '<p class="form-error">Не удалось загрузить все названия блоков. Пути доступны в подробностях.</p>' : '';
      openModal(`${modalHeader('Сравнение запусков')}<div class="run-comparison">
        <div class="comparison-values comparison-head">${headings}</div>
        <details class="config-section"><summary>Метаданные запусков</summary>${sides.map(side=>`<p>${side.role} · <code>${esc(side.id)}</code></p>`).join('')}</details>
        ${warning}${changes.length?changes.map(change=>comparisonChange(change,sides)).join(''):'<p>Изменений нет.</p>'}</div>`);
    }
    return {open,compare,dismiss(){session=null;}};
  }
  const exported={create,request,effectivePrompt,mergeOverrides,sourceAttempt};if(typeof module!=='undefined')module.exports=exported;else root.FlowlineContinuation=exported;
})(globalThis);
