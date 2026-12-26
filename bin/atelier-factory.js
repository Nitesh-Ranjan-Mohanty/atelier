#!/usr/bin/env node
'use strict';
const {createAgents}=require('../src/main/agents');
const {mail}=require('../src/main/agentmail');
async function main(){
  const [actor,action,id,version,...args]=process.argv.slice(2);
  if(!action||action==='--help'||actor==='--help') return [
    'Run in the project folder: atelier-factory AGENT ACTION ...',
    'board | goal TITLE BRIEF | plan ID VERSION PLAN',
    'ticket GOAL_ID VERSION WORKER PRIORITY TITLE CRITERIA',
    'start ID VERSION | assign ID VERSION WORKER NOTE',
    'block | report | changes | accept | close   ID VERSION NOTE',
    'Use numeric IDs and current versions from board. Quote multiword arguments.'
  ].join('\n');
  const root=process.cwd();
  const {agents}=await createAgents({root:()=>root,trusted:()=>true,enabled:()=>true}).readRoster();
  if(!agents.some(a=>a.id===actor)) throw Error('Choose an agent from the roster');
  const input={action,id:Number(id),version:Number(version),note:args.join(' ')};
  if(action==='goal') Object.assign(input,{title:id,detail:version});
  if(action==='ticket') Object.assign(input,{owner:args[0],priority:args[1],title:args[2],detail:args.slice(3).join(' ')});
  if(action==='assign') Object.assign(input,{owner:args[0],note:args.slice(1).join(' ')});
  return mail(root,agents,'factory',{agent:actor,input});
}
main().then(r=>console.log(typeof r==='string'?r:JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1});
