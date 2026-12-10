// Prepare local dependencies and rebuild the served bundles before launching.
import {spawn, spawnSync} from 'node:child_process';
function npm(args){
  const windows=process.platform==='win32';
  const run=spawnSync(windows?'cmd.exe':'npm',windows?['/d','/c','npm.cmd',...args]:args,{stdio:'inherit'});
  if(run.error)throw run.error;
  if(run.status!==0)throw Error(`npm ${args.join(' ')} failed. Check the output above.`);
}
import { createHash } from 'node:crypto';
import {readFileSync, existsSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
try {
  if(existsSync('.env')) process.loadEnvFile('.env');
  // A custom project must supply its own matching URL/key pair.
  if(!process.env.SUPABASE_URL && !process.env.SUPABASE_PUBLISHABLE_KEY && existsSync('config/supabase-public.env')) process.loadEnvFile('config/supabase-public.env');
  const stamp='node_modules/.trading-lock', digest=createHash('sha256').update(readFileSync('package-lock.json')).digest('hex');
  if(!existsSync(stamp) || readFileSync(stamp,'utf8')!==digest || !existsSync('node_modules/esbuild/package.json')) { npm(['ci','--include=dev']); writeFileSync(stamp,digest); }
  npm(['run','build:min']);
  const required=['SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY'];
  if(required.some(k=>!process.env[k]?.trim())){
    if(!process.stdin.isTTY)throw Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env or the environment.');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try{for(const k of required)if(!process.env[k]?.trim())process.env[k]=(await rl.question(`${k} (Supabase dashboard): `)).trim();}finally{rl.close();}
    const url=new URL(process.env.SUPABASE_URL),key=process.env.SUPABASE_PUBLISHABLE_KEY;
    if(url.protocol!=='https:'||url.href!==url.origin+'/'||!/^sb_publishable_[\w-]+$/.test(key))throw Error('Enter an HTTPS project origin and a Supabase publishable key (sb_publishable_...).');
    if(!existsSync('.env'))writeFileSync('.env',`SUPABASE_URL=${url.origin}\nSUPABASE_PUBLISHABLE_KEY=${key}\n`,{mode:0o600,flag:'wx'});
    else console.log('Using supplied settings for this run. Update your existing .env to keep them.');
  }
  await import('./serve.mjs');
  // Never block app startup or discard the shipped atlas when upstream is offline.
  if (process.env.LOGO_AUTO_SYNC !== '0') {
    let running = false;
    const refresh = () => {
      if (running) return;
      running = true;
      const job = spawn(process.execPath, ['scripts/sync-logos.mjs'], {stdio:['ignore','inherit','inherit'], windowsHide:true});
      job.on('close', () => { running = false; });
      job.on('error', error => console.warn(`Logo sync unavailable (${error.message}); using local logos.`));
      job.on('exit', code => { if (code) console.warn('Logo sync failed; local logos remain available. See docs/LOGOS.md.'); });
    };
    refresh(); setInterval(refresh, 6*3600000).unref();
  }
}catch(e){console.error('Startup failed:',e.message);process.exitCode=1;}
