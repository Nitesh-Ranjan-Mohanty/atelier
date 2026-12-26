const test=require('node:test'), assert=require('node:assert/strict');
const {mail}=require('../src/main/agentmail');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('goal through rework, blocked, review and close',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acf-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const agents=['manager','scrum','dev','other'].map(id=>({id,persona:id}));
 const run=(agent,action,data={})=>mail(dir,agents,'factory',{agent,input:{action,...data}},dir);
 const ref=t=>({id:t.id,version:t.version,note:'Evidence'});
 let g=run('manager','goal',{title:'Test',detail:'Goal'});
 assert.throws(()=>run('dev','plan',ref(g)));
 g=run('manager','plan',ref(g));
 let w=run('scrum','ticket',{...ref(g),owner:'dev',title:'Task',detail:'Checks'});
 assert.throws(()=>run('manager','close',ref(g)));
 assert.throws(()=>run('other','start',ref(w)));
 const first=w;
 w=run('dev','start',ref(w));
 assert.throws(()=>run('dev','start',ref(first)));
 w=run('dev','block',ref(w));
 w=run('scrum','assign',{...ref(w),owner:'dev'});
 for(const verdict of ['changes','accept']){
   w=run('dev','start',ref(w));
   w=run('dev','report',ref(w));
   assert.throws(()=>run('dev','accept',ref(w)));
   w=run('manager',verdict,ref(w));
 }
 assert.equal(run('manager','close',ref(g)).stage,'Closed');
 assert.equal(run('dev','board').items[0].stage,'Done');
 assert.equal(mail(dir,agents,'read',{agent:'manager'},dir).messages.filter(m=>m.body.includes('Review')).length,2);
});
