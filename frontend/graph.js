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
  function conditionComparison(text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Object.hasOwn(parsed,'result') &&
          Object.keys(parsed).length === 3 && ['eq','ne'].includes(parsed.operator) &&
          typeof parsed.value === 'string' && typeof parsed.source === 'string' && rawConditionReference(parsed.source)) return parsed;
    } catch {}
    return null;
  }
  function conditionReference(text) {
    let value = conditionComparison(text)?.source ?? String(text ?? '').trim();
    try { const parsed = JSON.parse(value); if (typeof parsed === 'string') value = parsed; } catch {}
    return rawConditionReference(value);
  }
  function conditionInputError(text) {
    if (conditionReference(text)) return '';
    try {
      const value = JSON.parse(text);
      if (!value || Array.isArray(value) || typeof value !== 'object') return 'Нужен JSON-объект {"result": true} или {"result": false}.';
      if (typeof value.result === 'boolean' || (typeof value.result === 'string' && rawConditionReference(value.result))) return '';
      if (!Object.hasOwn(value,'result') && Object.hasOwn(value,'operator')) return 'Нужны ссылка source, оператор eq или ne и строка value.';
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
  const cardWidth = 236, cardHeight = 210;
  function bounds(nodes) {
    const left = Math.min(...nodes.map(node => node.x));
    const top = Math.min(...nodes.map(node => node.y));
    const right = Math.max(...nodes.map(node => node.x + cardWidth));
    const bottom = Math.max(...nodes.map(node => node.y + cardHeight));
    return {left,top,right,bottom};
  }

  function minimapLayout(nodes, viewport, width, height) {
    const area = bounds(nodes);
    const left = Math.min(area.left,viewport.left), top = Math.min(area.top,viewport.top);
    const right = Math.max(area.right,viewport.right), bottom = Math.max(area.bottom,viewport.bottom);
    const scale = Math.min((width-16)/(right-left),(height-16)/(bottom-top));
    const x = (width-(left+right)*scale)/2, y = (height-(top+bottom)*scale)/2;
    const project = (left,top,w,h) => ({x:x+left*scale,y:y+top*scale,width:w*scale,height:h*scale});
    return {
      frame:project(viewport.left,viewport.top,viewport.right-viewport.left,viewport.bottom-viewport.top),
      cards:nodes.map(node => project(node.x,node.y,cardWidth,cardHeight)),
      point:(px,py) => ({
        x:Math.max(left,Math.min(right,(px-x)/scale)),
        y:Math.max(top,Math.min(bottom,(py-y)/scale))
      })
    };
  }

  // Try aligned rows first. A manually positioned card may leave room between slots.
  function freePosition(nodes, {left,top,right,bottom}) {
    const snap = n => Math.ceil(n/10)*10;
    const startX = snap(left), startY = snap(top);
    const dx = 280, dy = 280;
    const columns = Math.max(1,Math.floor((right-startX-cardWidth)/dx)+1);
    const rows = Math.max(1,Math.floor((bottom-startY-cardHeight)/dy)+1);
    const originX = startX + Math.max(0,Math.floor((right-startX-cardWidth-(columns-1)*dx)/20)*10);
    const originY = startY + Math.max(0,Math.floor((bottom-startY-cardHeight-(rows-1)*dy)/20)*10);
    const free = (x,y) => nodes.every(node => Math.abs(node.x-x) >= cardWidth+26 || Math.abs(node.y-y) >= cardHeight+56);
    for (let row=0; row<rows; row++) {
      const y = originY+row*dy;
      for (let col=0; col<columns; col++) {
        const x = originX+col*dx;
        if (free(x,y)) return {x,y};
      }
    }
    // At each possible row, skip occupied intervals. If the view is full, pan
    // to the nearest free space on the right without moving existing cards.
    let nearest;
    const starts = [originY,startY,...nodes.map(node => snap(node.y+cardHeight+56))];
    const sorted = [...nodes].sort((a,b) => a.x-b.x);
    for (const y of starts) {
      if (y < startY || (y !== originY && y+cardHeight > bottom)) continue;
      let x = startX;
      for (const node of sorted) {
        if (Math.abs(node.y-y) < cardHeight+56 && Math.abs(node.x-x) < cardWidth+26) x = snap(node.x+cardWidth+26);
      }
      if (x+cardWidth <= right) return {x,y};
      if (!nearest || x < nearest.x) nearest = {x,y};
    }
    return nearest;
  }

  const graph = {builtins, hasCycle, availableSources, availableTokens, executionType, jsonInputError, defaultOutputs, conditionComparison, conditionReference, conditionInputError, jsonReference, bounds, minimapLayout, freePosition};
  if (typeof module !== 'undefined' && module.exports) module.exports = graph;
  else root.FlowlineGraph = graph;
})(globalThis);
