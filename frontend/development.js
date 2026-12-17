'use strict';
(function (root) {
  const blocks = typeof module !== 'undefined' && module.exports ? require('./templates.js') : root.FlowlineTemplates;

  function templates(executorId) {
    if (typeof executorId !== 'string' || !executorId.trim()) throw new Error('Выберите исполнителя для шаблонов.');
    return [
      {
        id:'flowline-developer',name:'Разработчик',type:'ai',executor:executorId,
        prompt:'Ты разработчик. Работай в текущем изолированном рабочем дереве. Сначала изучи AGENTS.md и правила проекта. Задача находится в data.task, замечания тестировщика — в data.feedback, номер попытки — в data.iteration. Если задача пустая или состоит из пробелов, не придумывай задачу и не меняй код; сообщи об отсутствии задачи в changes. Изучи уже имеющиеся изменения: следующая попытка продолжает предыдущую работу. Реализуй задачу и исправь замечания, сохраняя изменения вне задачи. Запусти подходящие проверки. Не выполняй push, создание или изменение PR, merge, релиз и другие удалённые изменения. Верни JSON-объект с единственным строковым полем changes: что сделано, какие файлы изменены, какие команды проверок реально выполнены и с каким результатом. Явно сообщи о непроведённых проверках и оставшихся проблемах.',
        inputJson:JSON.stringify({task:'{{task}}',feedback:'{{loop_feedback}}',iteration:'{{loop_iteration}}'},null,2),
        outputs:[{key:'changes',name:'changes'}]
      },
      {
        id:'flowline-tester',name:'Тестировщик',type:'ai',executor:executorId,
        prompt:'Ты независимый тестировщик. Изучи AGENTS.md, фактический код и diff, проверь задачу data.task и запусти подходящие тесты. Не исправляй код. Не выполняй push, создание или изменение PR, merge, релиз. Верни JSON-объект с двумя строковыми полями decision и feedback. decision — строка JSON вида {"result":true}, только если задача выполнена и все необходимые проверки реально прошли; иначе {"result":false}. feedback содержит конкретные замечания, выполненные команды и результаты. Для отрицательного решения feedback обязателен. При пустой задаче или невозможности проверки верни отрицательное решение.',
        inputJson:JSON.stringify({task:'{{task}}',changes:'{{changes}}',iteration:'{{loop_iteration}}'},null,2),
        outputs:[{key:'decision',name:'decision'},{key:'feedback',name:'feedback'}],
        checkPolicy:{decisionOutputKey:'decision',feedbackOutputKey:'feedback'}
      }
    ];
  }

  function validateRole(template, role, outputs) {
    if (!template || template.type !== 'ai') throw new Error(`${role}: нужен AI-шаблон.`);
    const issues = blocks.validate(template);
    if (issues.length) throw new Error(`${role}: ${issues.join(' ')}`);
    for (const name of outputs) {
      if (!template.outputs.some(output => output.name === name)) throw new Error(`${role}: в шаблоне отсутствует выход ${name}.`);
    }
  }

  function pipeline({name,task,developer,tester,maxIterations = 3},newID) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Укажите название пайплайна.');
    if (typeof task !== 'string') throw new Error('Задача должна быть текстом.');
    if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 10) throw new Error('Число попыток должно быть от 1 до 10.');
    validateRole(developer,'Разработчик',['changes']);
    validateRole(tester,'Тестировщик',['decision','feedback']);
    if(!tester.checkPolicy)throw new Error('Тестировщик: задайте проверяющий блок в шаблоне. Сохранённые шаблоны не изменены.');

    const input = {id:newID('node'),type:'text',name:'Задача',text:task,x:40,y:100,inputs:{},outputs:[{id:newID('output'),name:'task'}]};
    const develop = blocks.instantiate(developer,newID,360,360);
    const check = blocks.instantiate(tester,newID,700,100);
    const condition={id:newID('node'),type:'condition',name:'Проверки пройдены?',x:1020,y:100,inputJson:`{{${check.id}.decision}}`,inputs:{},outputs:[],maxIterations};
    return {
      id:newID('pipeline'),name:name.trim(),description:'Разработка и проверка с доработкой по замечаниям тестировщика.',
      nodes:[input,develop,check,condition],
      edges:[{from:input.id,to:develop.id},{from:input.id,to:check.id},{from:develop.id,to:check.id},{from:check.id,to:condition.id},{from:condition.id,to:develop.id,branch:'no',loop:true}],
      viewport:{x:0,y:0,zoom:1}
    };
  }

  const development = {templates,pipeline};
  if (typeof module !== 'undefined' && module.exports) module.exports = development;
  else root.FlowlineDevelopment = development;
})(globalThis);
