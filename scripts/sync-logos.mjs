import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {readFile,writeFile,rename,readdir,unlink,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const require=createRequire(new URL('./logo-tools/package.json',import.meta.url));
const repo='alihesaraki/binance-icons', rev='scripts/logo-source.rev', dir='assets/images';
async function get(url){const r=await fetch(url,{signal:AbortSignal.timeout(90000)});if(!r.ok)throw Error(`GitHub returned ${r.status}`);return r;}
async function localAtlasIntact(){
 try {
  const index=JSON.parse(await readFile(`${dir}/logo-index.json`,'utf8'));
  if(index.columns!==32 || !index.keys?.length || index.sheets?.length!==3)return false;
  for(const [i,s] of index.sheets.entries()){
   if(s.size!==[20,40,60][i] || !/^coin-logos-[a-f0-9]{12}\.webp$/.test(s.file))return false;
   const hash=createHash('sha256').update(await readFile(`${dir}/${s.file}`)).digest('hex').slice(0,12);
   if(s.file!==`coin-logos-${hash}.webp`)return false;
  }
  return true;
 }catch{return false;}
}
async function sync(){
 const {sha}=await (await get(`https://api.github.com/repos/${repo}/commits/HEAD`)).json();
 if(!/^[a-f0-9]{40}$/.test(sha))throw Error('Invalid revision');
 if((await readFile(rev,'utf8').catch(()=>'' )).trim()===sha && await localAtlasIntact())return;
 let sharp,Zip; const load=()=>{sharp=require('sharp');Zip=require('adm-zip');};
 try{load();}catch{const win=process.platform==='win32';const r=spawnSync(win?'cmd.exe':'npm',win?['/d','/c','npm.cmd','install','--include=optional']:['install','--include=optional'],{cwd:new URL('./logo-tools/',import.meta.url),stdio:'inherit'});if(r.status!==0)throw Error('Cannot install logo tools with npm');load();}
 const zip=new Zip(Buffer.from(await (await get(`https://codeload.github.com/${repo}/zip/${sha}`)).arrayBuffer()));
 const icons=new Map();
 for(const e of zip.getEntries()){
  const p=path.posix.parse(e.entryName), ext=p.ext.toLowerCase();
  if(e.isDirectory||!['.png','.svg'].includes(ext)||['download','logo','MRVL-72f5','MSTR-d6e4'].includes(p.name)||e.entryName.split('/').some(x=>x.startsWith('.')))continue;
  const prev=icons.get(p.name);if(prev){if(prev.dir!==p.dir||prev.ext===ext)throw Error(`Ambiguous ticker: ${p.name}`);if(prev.ext==='.svg')continue;}
  icons.set(p.name,{e,ext,dir:p.dir});
 }
 const keys=[...icons.keys()].sort();if(!keys.length)throw Error('Empty logo archive');
 const manifest={columns:32,keys,sheets:[]};
 const tmp=await mkdtemp(`${dir}/.atlas-`);
 try{for(const size of [20,40,60]){
  const tiles=[];for(const [i,key] of keys.entries()){
   const input=await sharp(icons.get(key).e.getData(),{density:216}).resize(size,size,{fit:'contain',background:'#00000000'}).png().toBuffer();
   tiles.push({input,left:i%32*size,top:Math.floor(i/32)*size});
  }
  const data=await sharp({create:{width:32*size,height:Math.ceil(keys.length/32)*size,channels:4,background:'#00000000'}}).composite(tiles).webp({quality:72}).toBuffer();
  const file=`coin-logos-${createHash('sha256').update(data).digest('hex').slice(0,12)}.webp`;
  await writeFile(`${tmp}/${file}`,data);await rename(`${tmp}/${file}`,`${dir}/${file}`);manifest.sheets.push({size,file});
 }
 await writeFile(`${tmp}/index`,JSON.stringify(manifest)+'\n');await rename(`${tmp}/index`,`${dir}/logo-index.json`);
 await writeFile(`${tmp}/revision`,sha+'\n');await rename(`${tmp}/revision`,rev);
 for(const file of await readdir(dir))if(/^coin-logos-[a-f0-9]{12}\.webp$/.test(file)&&!manifest.sheets.some(s=>s.file===file))await unlink(`${dir}/${file}`);
 console.log(`Updated ${keys.length} logos to ${sha}`);
 }finally{await rm(tmp,{recursive:true,force:true});}
}
sync().catch(e=>{console.warn(`Logo sync: ${e.message}`);process.exitCode=1;});
