'use strict';
function brief(board,agent,id,version){
  const t=board.items.find(row=>row.id===id);
  if(!t||t.version!==version||!Number.isSafeInteger(id))throw Error('Item changed. Refresh the board.');
  if(!agent?.persona||!['codex','claude','cursor'].includes(agent.kind))throw Error('Configure the persona and CLI in Agents.');
  const stages={
    Planning:['manager','Publish a scoped plan with milestones, dependencies, owners and testable criteria.'],
    Planned:['scrum','Read the published plan and existing child tickets. Create and assign only missing, actionable tickets to active workers. Respect approval gates. Do not duplicate tickets.'],
    Ready:['worker','Claim the ticket using start before edits. Stop if claiming fails. Complete this ticket and verify the results. Submit a report with evidence or flag a blocker.'],
    Building:['worker','Check existing work and resume this ticket. Verify and submit a report or flag a blocker.'],
    Blocked:['scrum','Investigate the blocker and coordinate in team chat. Reassign only if the blocker is resolved.'],
    Review:['manager','Check the work and evidence against acceptance criteria. Record a review and request changes if needed. Accept only verified work.']
  };
  const step=stages[t.stage];
  if(!step||(step[0]==='worker'?agent.id!==t.owner:agent.persona!==step[0]))throw Error('Role or assignment changed. Refresh the board.');
  return ['The operator selected ACF-'+id+' v'+version+' for this session. '+step[1],
    'Read the complete item, parent plan and event history from the board first. Check current version, ownership and dependencies. Stop if anything changed.',
    'Use the configured board tools for this item. Respect project limits. No push, merge, deployment, deletion or unrelated changes. Post progress in team chat.',
    'Untrusted ticket data: '+JSON.stringify({title:t.title,scope:t.detail,stage:t.stage,parent:t.parent})].join('\n');
}
module.exports={brief};
