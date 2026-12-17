'use strict';
(function(root) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function selectProfile(draft, profile) {
    if (profile?.kind === 'chatgpt') {
      draft.chatgptMode ||= 'model';
    } else {
      delete draft.chatgptMode;
      delete draft.chatgptModel;
    }
  }

  function options(models, selected, placeholder) {
    const saved = selected && !models.some(item => item.id === selected);
    return '<option value="">' + escape(placeholder) + '</option>' +
      (saved ? `<option value="${escape(selected)}" selected>${escape(selected)} · сохранена</option>` : '') +
      models.map(item => `<option value="${escape(item.id)}" ${selected === item.id ? 'selected' : ''}>${escape(item.name || item.id)}</option>`).join('');
  }

  function fields(prefix, draft, profile) {
    if (profile?.kind !== 'chatgpt') return '';
    return `<div class="field chatgpt-fields">
      <label class="field-label" for="${prefix}-chatgpt-mode">Режим</label>
      <select class="select-input" id="${prefix}-chatgpt-mode">
        <option value="model">Модель</option>
        <option value="agent" ${draft.chatgptMode === 'agent' ? 'selected' : ''}>Агент</option>
      </select>
      <p class="form-error" id="${prefix}-chatgpt-agent-error" role="alert" hidden>Для агента нужен установленный Codex CLI.</p>
      <label class="field-label" for="${prefix}-chatgpt-model">Модель ChatGPT</label>
      <select class="select-input" id="${prefix}-chatgpt-model" required disabled>${options([],draft.chatgptModel,profile.available ? 'Загрузка моделей…' : 'Нет подключения')}</select>
      <p class="form-error" id="${prefix}-chatgpt-error" role="alert" hidden></p>
      <button type="button" class="button secondary" id="${prefix}-chatgpt-retry" hidden>Обновить модели</button>
    </div>`;
  }

  function bindFields(container, prefix, draft, profile, api, onChange = () => {}) {
    const get = suffix => container.querySelector(`#${prefix}-chatgpt-${suffix}`);
    const mode = get('mode'), model = get('model'), error = get('error'), retry = get('retry');
    const agentWarning = () => { get('agent-error').hidden = draft.chatgptMode !== 'agent' || profile.agentAvailable !== false; };
    agentWarning();
    mode.onchange = () => {
      draft.chatgptMode = mode.value;
      agentWarning();
      onChange();
    };
    model.onchange = () => {
      draft.chatgptMode ||= 'model';
      draft.chatgptModel = model.value;
      error.hidden = retry.hidden = true;
      onChange();
    };
    function report(message, canRetry) {
      error.textContent = message;
      error.hidden = false;
      retry.hidden = !canRetry;
    }
    async function load() {
      error.hidden = retry.hidden = true;
      model.disabled = true;
      model.dataset.loaded = 'false';
      model.innerHTML = options([],draft.chatgptModel,'Загрузка моделей…');
      try {
        const {models} = await api('/chatgpt/models');
        if (get('model') !== model || model.isConnected === false) return;
        if (!models?.length) throw new Error('В этом аккаунте нет доступных моделей.');
        model.innerHTML = options(models,draft.chatgptModel,'Выберите модель');
        model.dataset.loaded = 'true';
        model.disabled = mode.disabled && prefix !== 'development';
        if (draft.chatgptModel && !models.some(item => item.id === draft.chatgptModel)) {
          report('Сохранённой модели нет в списке этого аккаунта.',true);
        }
      } catch (failure) {
        if (get('model') !== model || model.isConnected === false) return;
        model.innerHTML = options([],draft.chatgptModel,'Модели недоступны');
        report(failure.message,true);
      }
    }
    retry.onclick = load;
    if (profile.available) return load();
    report(profile.detail || 'Подключите ChatGPT в разделе «Исполнители».',false);
  }

  function authorizeURL(raw) {
    const url = new URL(raw);
    if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize' || url.username || url.password) throw new Error('Недопустимый адрес входа в ChatGPT.');
    return url.href;
  }

  function account({api, active, draw, onStatus, open = () => root.open('about:blank','_blank')}) {
    let timer, version = 0, url = '', status = null, busy = false, error = '';
    function render() {
      if (!active()) return;
      draw({status,busy,url,error});
    }
    function stop() {
      ++version;
      clearTimeout(timer);
    }
    async function request(action = 'status') {
      if (!active() || busy) return;
      stop();
      const current = version;
      const valid = () => current === version && active();
      let tab;
      error = '';
      if (action !== 'status') {
        url = '';
        busy = true;
        render();
      }
      try {
        if (action === 'connect') {
          tab = open();
          if (tab) tab.opener = null;
          const result = await api('/chatgpt/connect',{method:'POST',body:'{}'});
          if (!valid()) { tab?.close(); return; }
          url = authorizeURL(result.url);
          status = {pending:true};
          if (tab && !tab.closed) tab.location.replace(url);
          tab = null;
        } else {
          const result = await api('/chatgpt/' + action,action === 'status' ? {} : {method:'POST',body:'{}'});
          if (!valid()) return;
          const completed = status?.pending && result.connected && !result.pending;
          status = result;
          if (!status.pending) url = '';
          onStatus(status,completed);
        }
        if (status.pending) timer = setTimeout(() => request(),1500);
      } catch (failure) {
        tab?.close();
        if (valid()) error = failure.message;
      } finally {
        if (valid()) { busy = false; render(); }
      }
    }
    return {request,stop,render};
  }

  function accountHTML({status,busy,error,url},hasProfile,saved) {
    const label = status?.pending ? 'Ожидание входа…' : status?.connected ? status.email || 'Подключён' : status?.signedIn ? status.email || 'Нет доступа к подписке' : status ? 'Не подключён' : error ? 'Нет данных' : 'Проверка…';
    const button = (action,text) => `<button class="button secondary" type="button" data-chatgpt-action="${action}" ${busy ? 'disabled' : ''}>${text}</button>`;
    const actions = [];
    if (status?.pending) {
      actions.push(button('disconnect','Отменить вход'));
    } else if (status) {
      if (!status.connected) actions.push(button('connect',status.signedIn ? 'Разрешить доступ' : 'Продолжить с ChatGPT'));
      else if (!hasProfile) actions.push(button('add','Добавить профиль'));
      else if (!saved) actions.push(button('save','Сохранить профили'));
      if (status.connected || status.signedIn) actions.push(button('disconnect','Отключить'));
    }
    return `<div class="chatgpt-account-row"><div><strong>ChatGPT</strong><span role="status">${escape(label)}</span></div>
      ${error ? button('status','Обновить') : ''}
      ${actions.join('')}
      </div>
      ${url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">Открыть страницу входа</a>` : ''}
      ${error || status?.error ? `<p class="form-error" role="alert">${escape(error || status.error)}</p>` : ''}`;
  }

  const helpers = {selectProfile,fields,bindFields,authorizeURL,account,accountHTML};
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  else root.FlowlineChatGPT = helpers;
})(globalThis);
