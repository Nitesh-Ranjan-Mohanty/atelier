'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const project=require('./project');
const limit=8*1024*1024;
const types={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',pdf:'application/pdf'};
function validate(files){
  if(!Array.isArray(files)||!files.length||files.length>5)throw Error('Choose 1 to 5 files');
  return files.map(f=>{
    const name=String(f.name||'').trim();
    if(!name||name.length>160||/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name))throw Error('Invalid attachment name');
    const ext=path.extname(name).slice(1).toLowerCase();
    if(!(f.bytes instanceof Uint8Array)||!f.bytes.length||f.bytes.length>limit)throw Error('Each file must be between 1 byte and 8 MB');
    const data=Buffer.from(f.bytes);
    const sig=data.subarray(0,12).toString('hex');
    const ok={png:sig.startsWith('89504e470d0a1a0a'),jpg:sig.startsWith('ffd8ff'),jpeg:sig.startsWith('ffd8ff'),webp:/^52494646.{8}57454250/.test(sig),gif:/^474946383[79]61/.test(sig),pdf:sig.startsWith('255044462d')};
    if(!Object.hasOwn(ok,ext)||!ok[ext])throw Error('Choose a valid PNG, JPEG, WebP, GIF or PDF');
    return {name,mime:types[ext],data};
  });
}
async function fromProject(root,relative){
  if(typeof relative!=='string'||path.isAbsolute(relative)||relative.split(/[\\/]/).some(p=>p.startsWith('.'))||relative.includes(':'))throw Error('Use a project-relative design file');
  const file=await project.resolve(root,relative);
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size>limit)throw Error('Choose a project file up to 8 MB');
  return {name:path.basename(file),bytes:await fs.readFile(file)};
}
const meta='id,item,message,name,mime,size,author,created';
function setup(db){
 db.exec(`CREATE TABLE IF NOT EXISTS attachments(id INTEGER PRIMARY KEY,item INTEGER,message INTEGER NOT NULL,name TEXT,mime TEXT,size INTEGER,author TEXT,created TEXT,data BLOB);
 CREATE INDEX IF NOT EXISTS attachment_msg ON attachments(message);
 CREATE INDEX IF NOT EXISTS attachment_item ON attachments(item);`);
}
function insert(db,files,author,item,message){
 const stmt=db.prepare('INSERT INTO attachments(item,message,name,mime,size,author,created,data) VALUES(?,?,?,?,?,?,?,?)');
 const created=new Date().toISOString();
 return validate(files).map(({name,mime,data})=>{
   const {lastInsertRowid:id}=stmt.run(item,message,name,mime,data.length,author,created,data);
   return {id,name,mime,size:data.length,item,message,author,created};
 });
}
function share(db,files,author,item,caption=''){
 const ticket=db.prepare('SELECT title FROM factory_items WHERE id=?').get(item);
 if(!ticket)throw Error('Ticket not found');
 const body='ACF-'+item+' · Attachments · '+ticket.title+'\n'+files.map(f=>f.name).join(', ')+(caption?'\n'+String(caption).slice(0,1500):'');
 const {lastInsertRowid}=db.prepare("INSERT INTO messages(sender,recipient,body,sent) VALUES(?,'@activity',?,?)").run(author,body,new Date().toISOString());
 return insert(db,files,author,item,lastInsertRowid);
}
function read(db,id){
 const row=db.prepare('SELECT '+meta+',data FROM attachments WHERE id=?').get(id);
 if(!row)throw Error('Attachment not found');
 return row;
}
function list(db,field,id){
 if(!['message','item'].includes(field))throw Error('Invalid attachment query');
 return db.prepare('SELECT '+meta+' FROM attachments WHERE '+field+'=? ORDER BY id DESC').all(id);
}
module.exports={setup,insert,share,read,list,fromProject,validate};
