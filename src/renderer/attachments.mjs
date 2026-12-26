import {codicon} from './icons.mjs';
const make=(tag,cls,text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
const size=n=>n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
export const accepts='.png,.jpg,.jpeg,.webp,.gif,.pdf';
export function picker(onFiles,onError){
 const input=make('input','acf-file');input.type='file';input.multiple=true;input.accept=accepts;input.hidden=true;
 input.onchange=async()=>{
   const files=[...input.files];input.value='';
   if(files.length)try{await onFiles(files)}catch(e){onError(e.message)}
 };
 return input;
}
export function checkFiles(files){
 if(files.length>5||files.some(f=>!f.size||f.size>8388608||!/[.](png|jpe?g|webp|gif|pdf)$/i.test(f.name)))throw Error('Choose up to five PNG, JPEG, WebP, GIF or PDF files, 8 MB each.');
}
export async function payload(files){
 checkFiles(files);
 return Promise.all(files.map(async f=>({name:f.name,bytes:new Uint8Array(await f.arrayBuffer())})));
}
export function dropZone(host,add,fail){
 host.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.stopPropagation();host.classList.add('acf-over')}});
 host.addEventListener('dragleave',()=>host.classList.remove('acf-over'));
 host.addEventListener('drop',async e=>{
   host.classList.remove('acf-over');
   if(!e.dataTransfer.files.length)return;
   e.stopPropagation();e.preventDefault();
   try{await add([...e.dataTransfer.files])}catch(err){fail(err.message)}
 });
}
export function draftFiles(files,change,fail){
 const tray=make('div','acf-tray');
 const add=items=>{checkFiles([...files,...items]);files.push(...items);paint();change()};
 const input=picker(add,fail);
 const button=make('button','ag-icon');button.type='button';button.title=button.ariaLabel='Attach files';
 button.append(codicon('attach'));button.onclick=()=>input.click();
 const paint=()=>{
   tray.replaceChildren(input,button);
   for(const file of files){
     const chip=make('button','acf-chip',file.name);chip.type='button';chip.title=chip.ariaLabel='Remove '+file.name;
     chip.append(codicon('close'));chip.onclick=()=>{files.splice(files.indexOf(file),1);paint();change()};
     tray.append(chip);
   }
 };
 paint();return {tray,add,paint};
}
export function gallery(api,files,fail){
 const list=make('div','acf-gallery');
 for(const f of files){
   const button=make('button','acf-preview');button.type='button';
   button.title=button.ariaLabel='View '+f.name+' · '+size(f.size)+' · '+f.author;
   const image=f.mime.startsWith('image/');
   const img=make('img','');img.alt=f.name;
   if(image){
     button.append(img);
     const observer=new IntersectionObserver(entries=>{
       if(!entries.some(e=>e.isIntersecting))return;
       observer.disconnect();
       api.agents('preview',f.id).then(url=>{img.src=url}).catch(e=>{img.alt=e.message});
     });
     observer.observe(img);
   }
   const name=make('span','',f.name);name.prepend(codicon(image?'file-media':'file-pdf'));button.append(name);
   button.onclick=async()=>{
     const dialog=make('dialog','acf-viewer');
     const close=make('button','text','Close');close.onclick=()=>dialog.close();
     const save=make('button','text primary','Save a copy');
     save.onclick=async()=>{try{await api.agents('exportAttachment',f.id)}catch(e){dialog.close();fail(e.message)}};
     const head=make('div','acf-viewer-head');
     head.append(make('strong','',f.name),save,close);
     dialog.append(head,make('small','',f.author+' · '+new Date(f.created).toLocaleString()+' · '+size(f.size)+' · #'+f.id));
     if(image){
       const full=make('img','');full.alt=f.name;
       full.onclick=()=>full.classList.toggle('zoom');
       dialog.append(full);
       try{full.src=await api.agents('attachment',f.id)}catch(e){fail(e.message);return}
     }else dialog.append(make('p','','PDF document · Save a copy to open in your PDF viewer.'));
     dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();close.focus();
   };
   list.append(button);
 }
 return list;
}
