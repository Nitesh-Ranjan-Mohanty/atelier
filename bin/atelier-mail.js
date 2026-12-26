#!/usr/bin/env node
'use strict';
const { createAgents } = require('../src/main/agents');
const { mail } = require('../src/main/agentmail');
async function main() {
  const [op, id, target, ...words] = process.argv.slice(2);
  const root = process.cwd();
  const roster = await createAgents({ root: () => root, trusted: () => true, enabled: () => true }).readRoster();
  if (roster.missing || roster.problem) throw new Error(roster.problem || 'Run from the project containing .atelier/agents.json');
  if (op === 'review') {
    const result = await require('../src/main/agentreview').summary(root,id);
    if (!result) throw Error('No unique local check for that Git revision');
    return {result};
  }
  if (op === 'list') return roster.agents.map(({id,name,role}) => ({id,name,role}));
  if (!roster.agents.some(a => a.id === id)) throw new Error('Choose an agent ID from list');
  if (op === 'chat') return mail(root,roster.agents,'read',{after:Number(target??0)});
  if (op === 'update') return mail(root,roster.agents,'activity',{agent:id,body:[target,...words].join(' ')});
  if (op === 'read') return mail(root, roster.agents, op, {agent:id, after:Number(target ?? 0)});
  if (op === 'send') return mail(root, roster.agents, op, {from:id, to:target, body:words.join(' ')});
  throw new Error('Use list, chat ID [after], update ID TEXT, read ID [after], or send ID TARGET TEXT');
}
main().then(data => console.log(JSON.stringify(data,null,2))).catch(err => { console.error(err.message); process.exitCode=1; });
