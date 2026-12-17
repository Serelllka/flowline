'use strict';
(function (root) {
  const builtins = ['context', 'repository', 'branch', 'commit', 'pull_request', 'loop_iteration', 'loop_feedback'];
  function hasCycle(nodes, edges) {
    const waiting = new Set(nodes.map(node => node.id));
    const done = new Set();
    while (waiting.size) {
      const ready = [...waiting].filter(id => edges.filter(edge => !edge.loop && edge.to === id).every(edge => done.has(edge.from)));
      if (!ready.length) return true;
      ready.forEach(id => { waiting.delete(id); done.add(id); });
    }
    return false;
  }
  function availableSources(pipeline, node) {
    return pipeline.edges.filter((edge,index,edges) => !edge.loop && edge.to === node.id && edges.findIndex(item => !item.loop && item.from === edge.from && item.to === edge.to) === index).flatMap(edge => {
      const source = pipeline.nodes.find(item => item.id === edge.from);
      return (source?.outputs || []).map(output => ({nodeId: source.id, outputId: output.id, name: output.name, nodeName: source.name}));
    });
  }
  function availableTokens(pipeline, node) {
    const sources = availableSources(pipeline, node);
    const tokens = [...builtins];
    for (const source of sources) {
      if (sources.filter(item => item.name === source.name).length === 1 && !builtins.includes(source.name)) tokens.push(source.name);
      tokens.push(`${source.nodeId}.${source.name}`);
    }
    return [...new Set([...tokens, ...Object.keys(node.inputs || {})])];
  }
  function executionType(node) {
    if (node.type === 'condition') return 'condition';
    if (node.type === 'text') return 'text';
    if (node.type === 'cmd') return 'cmd';
    if (['ai', '', undefined, 'develop', 'review', 'test', 'publish', 'prompt'].includes(node.type)) return 'ai';
    return '';
  }
  function jsonInputError(text) {
    try {
      const value = JSON.parse(text);
      return value && typeof value === 'object' && !Array.isArray(value) ? '' : 'Требуется JSON-объект, например {}.';
    } catch (error) { return `Некорректный JSON: ${error.message}`; }
  }
  function defaultOutputs(type, newID) {
    if (type === 'condition') return ['yes','no'].map(name => ({id:newID(),name}));
    return type === 'cmd'
      ? ['stdout', 'stderr', 'exitCode'].map(source => ({id:newID(), name:source, source}))
      : [{id:newID(), name:type === 'text' ? 'text' : 'result'}];
  }
  function rawConditionReference(text) {
    const match = String(text ?? '').trim().match(/^\{\{\s*([A-Za-z0-9_-]+\.[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/);
    return match ? match[1] : '';
  }
  function conditionReference(text) {
    let value = String(text ?? '').trim();
    try { const parsed = JSON.parse(value); if (typeof parsed === 'string') value = parsed; } catch {}
    return rawConditionReference(value);
  }
  function conditionInputError(text) {
    if (conditionReference(text)) return '';
    try {
      const value = JSON.parse(text);
      if (!value || Array.isArray(value) || typeof value !== 'object') return 'Нужен JSON-объект {"result": true} или {"result": false}.';
      if (typeof value.result === 'boolean' || (typeof value.result === 'string' && rawConditionReference(value.result))) return '';
      return 'Поле result должно быть true или false без кавычек.';
    } catch { return 'Нужен корректный JSON или ссылка {{блок.выход}} на JSON предыдущего блока.'; }
  }
  function jsonReference(text, position, token) {
    let inString = false, escaped = false;
    for (const char of text.slice(0,position)) {
      if (escaped) { escaped = false; continue; }
      if (char === '\\' && inString) escaped = true;
      else if (char === '"') inString = !inString;
    }
    const reference = `{{${token}}}`;
    return inString ? reference : JSON.stringify(reference);
  }
  const graph = {builtins, hasCycle, availableSources, availableTokens, executionType, jsonInputError, defaultOutputs, conditionReference, conditionInputError, jsonReference};
  if (typeof module !== 'undefined' && module.exports) module.exports = graph;
  else root.FlowlineGraph = graph;
})(globalThis);
