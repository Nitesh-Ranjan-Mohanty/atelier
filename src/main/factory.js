'use strict';
// Run inside the project mailbox transaction so each handoff and its notification commit together.
function factory(db,agents,actor,input,notify) {
  db.exec(`CREATE TABLE IF NOT EXISTS factory_items (
    id INTEGER PRIMARY KEY, parent INTEGER, title TEXT, detail TEXT, stage TEXT, priority TEXT,
    owner TEXT, version INTEGER, updated TEXT);
    CREATE TABLE IF NOT EXISTS factory_events (
    id INTEGER PRIMARY KEY, item INTEGER, actor TEXT, action TEXT, note TEXT, stamp TEXT);`);
  const {action,id,version}=input;
  const person=name=>agents.find(a=>a.id===name);
  const role=a=>a?.persona || (['manager','scrum'].includes(a?.id)?a.id:'');
  const group=r=>agents.filter(a=>role(a)===r).map(a=>a.id);
  const human=actor==='@you';
  if(!human&&!person(actor)) throw Error('Unknown agent');
  if(action==='board') return {items:db.prepare('SELECT * FROM factory_items ORDER BY id DESC').all(),
    events:db.prepare('SELECT * FROM factory_events ORDER BY id').all()};
  function field(key,max=1500) {
    const v=input[key];
    if(typeof v!=='string'||!v.trim()||v.length>max) throw Error('Enter '+key+' (1 to '+max+' characters)');
    return v.trim();
  }
  const stamp=new Date().toISOString();
  const isNew=['goal','ticket'].includes(action);
  const item=action==='goal'?null:db.prepare('SELECT * FROM factory_items WHERE id=?').get(id??-1);
  if(action!=='goal'&&(!item||item.version!==version)) throw Error('Item changed or missing. Refresh the board.');
  const managers=group('manager'), scrum=group('scrum');
  let target=[], stage, note='', owner=item?.owner||'', key=id;
  const check=(allowed,stages)=>{
    if(!human&&!allowed.includes(actor)) throw Error('This action belongs to another role');
    if(stages&&!stages.includes(item.stage)) throw Error('Invalid stage');
  };
  const worker=()=> {
    const a=person(field('owner',40));
    if(!a||['manager','scrum'].includes(role(a))) throw Error('Choose a worker from the team');
    return a.id;
  };
  switch(action) {
    case 'goal': check(managers); stage='Planning'; target=managers; break;
    case 'plan': check(managers,['Planning']); stage='Planned'; target=scrum; break;
    case 'ticket': check(scrum,['Planned']); owner=worker(); stage='Ready'; target=[owner]; break;
    case 'assign': check(scrum,['Ready','Blocked']); owner=worker(); stage='Ready'; target=[owner]; break;
    case 'start': check([owner],['Ready']); stage='Building'; target=scrum; break;
    case 'block': check([owner],['Building']); stage='Blocked'; target=[...scrum,...managers]; break;
    case 'report': check([owner],['Building']); stage='Review'; target=managers; break;
    case 'changes': check(managers,['Review']); stage='Ready'; target=[owner,...scrum]; break;
    case 'accept': check(managers,['Review']); stage='Done'; target=[owner,...scrum]; break;
    case 'close': {
      check(managers,['Planned']);
      const kids=db.prepare('SELECT stage FROM factory_items WHERE parent=?').all(id);
      if(!kids.length||kids.some(k=>k.stage!=='Done')) throw Error('Complete all tickets first');
      stage='Closed'; target=scrum; break;
    }
    default: throw Error('Unknown factory action');
  }
  if(isNew) {
    const priority=input.priority||'Normal';
    if(!['Urgent','High','Normal','Low'].includes(priority)) throw Error('Invalid priority');
    note=field('detail');
    key=db.prepare(`INSERT INTO factory_items(id,parent,title,detail,stage,priority,owner,version,updated)
      VALUES((SELECT max(coalesce(max(id),0),coalesce((SELECT retired_id FROM factory_reset WHERE id=1),0))+1 FROM factory_items),?,?,?,?,?,?,1,?)`)
      .run(item?.id??null,field('title',120),note,stage,priority,owner,stamp).lastInsertRowid;
  } else {
    note=action==='start'?'Work started':field('note');
    db.prepare('UPDATE factory_items SET stage=?, owner=?,version=version+1, updated=? WHERE id=?').run(stage,owner,stamp,id);
  }
  db.prepare('INSERT INTO factory_events(item,actor,action,note,stamp) VALUES(?,?,?,?,?)').run(key,actor,action,note,stamp);
  const result=db.prepare('SELECT * FROM factory_items WHERE id=?').get(key);
  const recipients=[...new Set(target)].filter(to=>to!==actor);
  for(const to of recipients.length?recipients:['@activity']) notify(to,'ACF-'+key+' · '+stage+' · '+result.title+'\n'+note+'\nSee Agent Code Factory for the full brief and history.');
  return {...result,recipients};
}
module.exports={factory};
