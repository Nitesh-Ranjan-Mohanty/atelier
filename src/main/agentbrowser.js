'use strict';
const path=require('node:path'),assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright-core');
module.exports = async function check(cwd,name) {
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
 try {
 const dir=fs.realpathSync(path.join(cwd,'dist')); const p=await browser.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',async r=>{const u=new URL(r.request().url());const f=path.join(dir,u.pathname);if(u.origin==='http://test.local'&&fs.existsSync(f)&&fs.realpathSync(f).startsWith(dir+path.sep)&&fs.statSync(f).isFile())return r.fulfill({path:f});return r.fulfill({status:404,body:''})});
 for(const width of [390,1280])for(const colorScheme of ['light','dark']){
 await p.setViewportSize({width,height:850});await p.emulateMedia({colorScheme});
 await p.goto('http://test.local/'+name+'.html');await p.waitForTimeout(500);
 const result=await p.evaluate(name=>{
 const q=s=>document.querySelector(s);
 if(name==='nucleus'){
 const line=q('polyline#binding-curve');return [line.points.length,line.getTotalLength(),getComputedStyle(line).stroke,line.getBoundingClientRect().height]}
 if(name!=='polymers')return [document.querySelectorAll('h1').length,document.documentElement.scrollWidth<=innerWidth]; const out=id=>q('#'+id+' output').textContent;const click=id=>q('#'+id).click();
 click('finish');const end=out('grow');click('reset');click('add');
 for(const id of ['pull','stretch','heat','temp','load']){let el=q('#'+id);el.value=el.max;el.dispatchEvent(new Event('input'))}
 click('links');click('unlink');click('release');
 const routes=[...document.querySelectorAll('#route button')].map(b=>{b.click();return out('bottle')});
 return [end,out('grow'),out('tangle'),out('rubber'),out('soft'),new Set(routes).size,document.querySelectorAll('canvas').length];
 },name);

 assert.equal(errors.length,0);
 if(name==='nucleus')assert(result[0]===249&&result[1]>400&&result[2]!=='none'&&result[3]>0);
 else if(name==="polymers") assert(result[0].includes('20,000')&&result[1].includes('4 units')&&result[2].includes('Long: clear')&&result[3].includes('slipped')&&result[4].includes('100%')&&result[5]===5&&result[6]>=4); else assert(result[0]===1&&result[1]);
 }
 return name+' browser checks passed at 390 and 1280 px in light and dark'+(name==='nucleus'?' (249 curve points)':name==='polymers'?' (growth, tangles, stretch, softening and five bottle routes)':'');
 } finally { await browser.close(); }
};
