'use strict';
(function (root) {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const executable = node => !['text','condition'].includes(node.type);

  function reachable(pipeline, start, reverse = false) {
    const found = new Set(), pending = [start];
    while (pending.length) {
      const id = pending.pop();
      if (found.has(id)) continue;
      found.add(id);
      for (const edge of pipeline.edges) {
        if ((reverse ? edge.to : edge.from) === id) pending.push(reverse ? edge.from : edge.to);
      }
    }
    return found;
  }

  function contains(pipeline, nodeId) {
    const loops = pipeline.edges.filter(edge => edge.loop).map(edge => ({startNodeId:edge.to,endNodeId:edge.from}));
    if (pipeline.loop) loops.push(pipeline.loop);
    if (!loops.length) return false;
    const forward = {edges:pipeline.edges.filter(edge => !edge.loop)};
    return loops.some(loop => reachable(forward,loop.startNodeId).has(nodeId) && reachable(forward,loop.endNodeId,true).has(nodeId));
  }

  function validate(pipeline, loop) {
    if (!loop) return [];
    const start = pipeline.nodes.find(node => node.id === loop.startNodeId);
    const end = pipeline.nodes.find(node => node.id === loop.endNodeId);
    const issues = [];
    if (!start || !end || !executable(start) || !executable(end) || start.id === end.id) issues.push('Выберите два разных блока AI или CMD.');
    if (!Number.isInteger(loop.maxIterations) || loop.maxIterations < 1 || loop.maxIterations > 10) issues.push('Лимит попыток — целое число от 1 до 10.');
    if (!end?.outputs?.some(output => output.id === loop.verdictOutputId)) issues.push('Выберите выход с вердиктом OK / REWORK.');
    if (!end?.outputs?.some(output => output.id === loop.feedbackOutputId) || loop.feedbackOutputId === loop.verdictOutputId) issues.push('Для замечаний нужен отдельный выход.');
    if (start && end) {
      const afterStart = reachable(pipeline,start.id), beforeEnd = reachable(pipeline,end.id,true);
      if (!afterStart.has(end.id)) issues.push('Соедините начало цикла с проверяющим блоком обычными связями.');
      const body = new Set([...afterStart].filter(id => beforeEnd.has(id)));
      if (pipeline.edges.some(edge => body.has(edge.from) && edge.from !== end.id && !body.has(edge.to))) issues.push('Выход из цикла должен проходить через проверяющий блок.');
    }
    return issues;
  }

  function defaults(pipeline) {
    const nodes = pipeline.nodes.filter(executable), end = nodes.at(-1);
    return {startNodeId:nodes[0]?.id || '',endNodeId:end?.id || '',verdictOutputId:end?.outputs?.find(output => output.name === 'verdict')?.id || '',feedbackOutputId:end?.outputs?.find(output => output.name === 'feedback')?.id || '',maxIterations:3};
  }

  function outputOptions(pipeline, nodeId, selected) {
    const node = pipeline.nodes.find(item => item.id === nodeId);
    return '<option value="">Выберите результат</option>' + (node?.outputs || []).map(output => `<option value="${escape(output.id)}" ${output.id === selected ? 'selected' : ''}>${escape(output.name)}</option>`).join('');
  }

  function form(pipeline, loop) {
    const nodes = pipeline.nodes.filter(executable);
    const options = selected => '<option value="">Выберите блок</option>' + nodes.map(node => `<option value="${escape(node.id)}" ${node.id === selected ? 'selected' : ''}>${escape(node.name)}</option>`).join('');
    return `<p class="modal-intro">OK завершает цикл. REWORK передаёт замечания в следующую попытку. Ошибка исполнителя останавливает запуск.</p><div class="field"><label class="field-label" for="loop-start">Повторять с блока</label><select class="select-input" id="loop-start">${options(loop.startNodeId)}</select></div><div class="field"><label class="field-label" for="loop-end">Проверяющий блок</label><select class="select-input" id="loop-end">${options(loop.endNodeId)}</select></div><div class="field"><label class="field-label" for="loop-verdict">Вердикт · OK / REWORK</label><select class="select-input" id="loop-verdict">${outputOptions(pipeline,loop.endNodeId,loop.verdictOutputId)}</select></div><div class="field"><label class="field-label" for="loop-feedback">Замечания</label><select class="select-input" id="loop-feedback">${outputOptions(pipeline,loop.endNodeId,loop.feedbackOutputId)}</select></div><div class="field"><label class="field-label" for="loop-limit">Максимум попыток</label><input class="input" id="loop-limit" type="number" min="1" max="10" step="1" required value="${escape(loop.maxIterations)}"></div>`;
  }

  function edge(pipeline, readonly = false) {
    const loop = pipeline.loop;
    if (!loop) return '';
    const start = pipeline.nodes.find(node => node.id === loop.startNodeId), end = pipeline.nodes.find(node => node.id === loop.endNodeId);
    if (!start || !end) return '';
    const x1 = end.x+236, x2 = start.x, y1 = end.y+117, y2 = start.y+117;
    const top = Math.min(...pipeline.nodes.map(node => node.y))-45;
    const path = `M ${x1} ${y1} C ${x1+65} ${y1}, ${x1+65} ${top}, ${x1} ${top} L ${x2} ${top} C ${x2-65} ${top}, ${x2-65} ${y2}, ${x2} ${y2}`;
    return `<g class="loop-edge"><path class="edge-hit" data-loop-edge="true" d="${path}" ${readonly ? '' : 'tabindex="0" role="button"'} aria-label="Цикл при REWORK, максимум ${escape(loop.maxIterations)} попыток"/><path class="edge-line loop-line" d="${path}" marker-end="url(#edge-arrow)"/><text class="loop-label" x="${(x1+x2)/2}" y="${top-9}" text-anchor="middle">REWORK · до ${escape(loop.maxIterations)} попыток</text></g>`;
  }

  const api = {validate,defaults,outputOptions,form,edge,contains};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlowlineLoops = api;
})(globalThis);
