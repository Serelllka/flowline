'use strict';
(function(root) {
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const pretty = value => typeof value === 'string' ? value : JSON.stringify(value,null,2);
  function versionLabel(version) {
    const date=new Date(version.createdAt);
    return [`Версия ${version.version}`,Number.isNaN(date.getTime())?'':date.toLocaleString('ru-RU')].filter(Boolean).join(' · ');
  }
  const reservedAliases=['context','repository','branch','commit','pull_request','loop_iteration','loop_feedback'];
  function suggestedAlias(name,reserved=[]) {
    const used=new Set([...reservedAliases,...reserved]);
    const base=String(name || '').replace(/[^A-Za-z0-9_]+/g,'_').replace(/^_+|_+$/g,'') || 'document';
    const valid=/^[A-Za-z_]/.test(base)?base:`document_${base}`;
    let result=valid,index=2;while(used.has(result))result=`${valid}_${index++}`;
    return result;
  }
  function create({element,api,getRepositories,openModal,closeModal,modalHeader,getModal}) {
    let repositoryId='',revision=null,artifacts=[],generation=0;
    const modal = () => getModal();
    const fail = error => { const target = modal().querySelector('[data-library-error]') || element.querySelector('[data-library-error]'); if(target) target.textContent=error.message; };
    const safely = handler => async event => { try { await handler(event); } catch(error) { fail(error); } };
    const heading = () => `<div class="templates-heading"><h1>Контекст и артефакты</h1><select class="select-input" data-project>${getRepositories().map(repo=>`<option value="${esc(repo.id)}" ${repo.id===repositoryId?'selected':''}>${esc(repo.name)}</option>`).join('')}</select></div><p class="form-error" data-library-error role="alert"></p>`;
    function render() {
      element.innerHTML=heading()+(revision ? `<div class="project-layout"><form data-context-form><h2>Контекст проекта · v${revision.revision}</h2><label class="field-label" for="project-instructions">Инструкции</label><textarea class="input prompt-input" id="project-instructions">${esc(revision.instructions)}</textarea><div data-context-pins>${pins(revision.artifacts)}</div><button class="button secondary" type="button" data-context-add>+ Версия артефакта</button><button class="button primary" type="submit">Сохранить контекст</button></form><section><div class="templates-heading"><h2>Артефакты</h2><button class="button secondary" data-artifact-new>Создать</button></div>${artifacts.map(item=>`<button class="artifact-card" data-artifact="${esc(item.id)}"><strong>${esc(item.name)}</strong><small>${esc(item.kind)}</small></button>`).join('') || '<p>Артефактов пока нет.</p>'}</section></div>` : '<p>Добавьте репозиторий для работы с контекстом.</p>');
      element.querySelector('[data-project]').onchange=e=>load(e.target.value);
      if(!revision)return;
      element.querySelector('[data-context-form]').onsubmit=safely(async event=>{event.preventDefault(); const button=event.submitter; if(button)button.disabled=true; try {const current=generation,selected=revision;const saved=await api(`/repositories/${encodeURIComponent(repositoryId)}/project-context`,{method:'PUT',body:JSON.stringify({expectedRevision:selected.revision,instructions:element.querySelector('#project-instructions').value,artifacts:selected.artifacts})});if(current!==generation)return;revision=saved;render();} finally {if(button)button.disabled=false;}});
      element.querySelector('[data-context-add]').onclick=safely(async()=>{revision.instructions=element.querySelector('#project-instructions').value; const selected=revision; await pickVersion(pin=>{if(revision!==selected)return;revision.instructions=element.querySelector('#project-instructions').value;revision.artifacts.push(pin);render();},{reservedNames:revision.artifacts.map(pin=>pin.name)});});
      element.querySelectorAll('[data-pin-remove]').forEach(button=>button.onclick=()=>{revision.instructions=element.querySelector('#project-instructions').value;revision.artifacts.splice(Number(button.dataset.pinRemove),1);render();});
      element.querySelector('[data-artifact-new]').onclick=()=>editArtifact();
      element.querySelectorAll('[data-artifact]').forEach(button=>button.onclick=safely(()=>history(button.dataset.artifact)));
    }
    function pins(values=[]) {return values.map((pin,i)=>`<div class="input-binding"><span>${esc(pin.name)}<small>версия закреплена</small><details class="config-section"><summary>Метаданные</summary><code>${esc(pin.versionId)}</code></details></span><button type="button" class="icon-button" data-pin-remove="${i}" aria-label="Удалить версию">×</button></div>`).join('');}
    async function load(id) {
      const current=++generation;repositoryId=id || repositoryId || getRepositories()[0]?.id || '';revision=null;artifacts=[];render();if(!repositoryId)return;
      element.querySelector('[data-library-error]').textContent='Загрузка…';
      try {const data=await Promise.all([api(`/repositories/${encodeURIComponent(repositoryId)}/project-context`),api(`/repositories/${encodeURIComponent(repositoryId)}/artifacts`)]);if(current!==generation)return;[revision,artifacts]=data;revision.artifacts ||= [];render();}catch(error){if(current===generation)fail(error);}
    }
    async function pickVersion(onSelect,options={}) {
      const projectGeneration=generation;
      openModal(`${modalHeader('Выбрать документ')}<p data-library-error class="form-error" role="alert"></p><label class="field-label" for="pick-artifact">Документ</label><select id="pick-artifact" class="select-input" data-pick-artifact><option value="">Выберите документ</option>${artifacts.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}</select><label class="field-label" for="pick-version">Версия</label><select id="pick-version" class="select-input" data-pick-version disabled><option value="">Сначала выберите документ</option></select><details class="config-section" data-pin-advanced><summary>Дополнительно</summary><label class="field-label" for="pin-name">Имя в данных блока</label><input id="pin-name" class="input" data-pin-name></details><button class="button primary" data-pick-save disabled>Выбрать</button>`);
      const dialog=modal(),artifactField=dialog.querySelector('[data-pick-artifact]'),versionField=dialog.querySelector('[data-pick-version]'),nameField=dialog.querySelector('[data-pin-name]'),save=dialog.querySelector('[data-pick-save]');
      let request=0;
      const active=()=>projectGeneration===generation && modal().querySelector('[data-pick-save]')===save;
      artifactField.onchange=async event=>{
        const selected=event.target.value,token=++request;
        save.disabled=true;versionField.disabled=true;versionField.value='';
        versionField.innerHTML='<option value="">Загрузка…</option>';
        if(!nameField.value.trim())nameField.value=suggestedAlias(artifacts.find(item=>item.id===selected)?.name,options.reservedNames);
        try {
          const versions=selected?await api(`/artifacts/${encodeURIComponent(selected)}/versions`):[];
          if(token!==request || !active())return;
          versionField.innerHTML=`<option value="">${versions.length?'Выберите версию':'Нет версий'}</option>`+versions.map(v=>`<option value="${esc(v.id)}">${esc(versionLabel(v))}</option>`).join('');
          versionField.disabled=!versions.length;
        } catch(error) {if(token===request && active()){versionField.innerHTML='<option value="">Не удалось загрузить версии</option>';fail(error);}}
      };
      versionField.onchange=event=>{save.disabled=!event.target.value;};
      save.onclick=safely(()=>{
        if(!active())return;
        const name=nameField.value.trim(),versionId=versionField.value;
        if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||[...reservedAliases,...(options.reservedNames || [])].includes(name)){
          dialog.querySelector('[data-pin-advanced]').open=true;
          throw Error('Имя должно быть уникальным: латинские буквы, цифры и подчёркивания.');
        }
        if(!versionId)throw Error('Выберите версию документа.');
        onSelect({name,versionId});closeModal();
      });
    }
    async function history(id) {
      const artifact=artifacts.find(item=>item.id===id),projectGeneration=generation;
      openModal(`${modalHeader(artifact?.name || 'Артефакт')}<p data-library-error class="form-error" role="alert"></p><div class="artifact-versions" data-version-list>Загрузка…</div><div data-version-detail></div>`);
      const dialog=modal(),list=dialog.querySelector('[data-version-list]'),detail=dialog.querySelector('[data-version-detail]'),error=dialog.querySelector('[data-library-error]');
      const active=()=>projectGeneration===generation && !dialog.closest?.('[hidden]') && modal().querySelector('[data-version-list]')===list;
      let request=0;
      try {
        const versions=await api(`/artifacts/${encodeURIComponent(id)}/versions`);
        if(!active())return;
        list.innerHTML=versions.map(v=>`<button class="button secondary" data-version="${esc(v.id)}">${esc(versionLabel(v))}</button>`).join('') || '<p>Версий пока нет.</p>';
        dialog.querySelectorAll('[data-version]').forEach(button=>button.onclick=async()=>{
          if(!active())return;
          const token=++request;
          detail.textContent='Загрузка…';error.textContent='';
          try {
            const version=await api(`/artifacts/${encodeURIComponent(id)}/versions/${encodeURIComponent(button.dataset.version)}`);
            if(token!==request || !active())return;
            detail.innerHTML=`<p>${esc(versionLabel(version))}</p><details class="config-section"><summary>Метаданные</summary><p>${esc(version.id)} · ${esc(version.sha256)} · ${version.byteLength} bytes</p><pre>${esc(pretty(version.origin))}</pre></details><pre class="artifact-content">${esc(version.content)}</pre><button class="button secondary" data-version-edit>Новая версия на основе этой</button>`;
            dialog.querySelector('[data-version-edit]').onclick=()=>{if(token===request && active())editArtifact(artifact,version);};
          } catch(failure) {if(token===request && active()){detail.textContent='';error.textContent=failure.message;}}
        });
      } catch(failure) {if(active()){list.textContent='';error.textContent=failure.message;}}
    }
    function editArtifact(artifact,base) {
      openModal(`${modalHeader(artifact?'Новая версия':'Создать артефакт')}<form data-artifact-form><p data-library-error class="form-error"></p>${artifact?`<h3>${esc(artifact.name)}</h3>`:'<label class="field-label">Название</label><input class="input" data-artifact-name required><label class="field-label">Формат</label><select class="select-input" data-artifact-kind><option value="text">Text</option><option value="markdown">Markdown</option><option value="json">JSON</option></select>'}<label class="field-label">Содержимое</label><textarea class="input prompt-input code-input" data-artifact-content>${esc(base?.content || '')}</textarea><button class="button primary" type="submit">Сохранить новую версию</button></form>`);
      const dialog=modal(),form=dialog.querySelector('[data-artifact-form]'),projectGeneration=generation,selectedRepository=repositoryId;
      const active=()=>projectGeneration===generation && !dialog.closest?.('[hidden]') && modal().querySelector('[data-artifact-form]')===form;
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!active())return;
        const button=event.submitter;
        try {
          const content=dialog.querySelector('[data-artifact-content]').value,kind=artifact?.kind || dialog.querySelector('[data-artifact-kind]').value;
          if(kind==='json')JSON.parse(content);
          if(button)button.disabled=true;
          await api(artifact?`/artifacts/${encodeURIComponent(artifact.id)}/versions`:`/repositories/${encodeURIComponent(selectedRepository)}/artifacts`,{method:'POST',body:JSON.stringify(artifact?{content,expectedHeadVersionId:artifact.headVersionId,baseVersionId:base.id}:{name:dialog.querySelector('[data-artifact-name]').value,kind,content})});
          if(!active())return;
          const updated=await api(`/repositories/${encodeURIComponent(selectedRepository)}/artifacts`);
          if(!active())return;
          if(revision)revision.instructions=element.querySelector('#project-instructions').value;
          artifacts=updated;render();closeModal();
        } catch(error) {if(active())dialog.querySelector('[data-library-error]').textContent=error.message;}
        finally {if(button)button.disabled=false;}
      };

    }
    return {load,pickVersion,get repositoryId(){return repositoryId;}};
  }
  const exported={create,versionLabel,suggestedAlias};if(typeof module!=='undefined')module.exports=exported;else root.FlowlineProjectLibrary=exported;
})(globalThis);
