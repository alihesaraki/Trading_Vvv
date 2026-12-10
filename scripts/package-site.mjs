// Package a runnable authenticated Node site, never a publicly served static tree.
import {cp, mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
const stage=await mkdtemp('./.site-stage-');
try {
  for(const path of ['index.html','scripts/serve.mjs','scripts/auth-service.mjs','dist/min/app.js','dist/min/style.css','assets/images','assets/vendor/lightweight-charts.standalone.production.js',...['alert-database','early-fetch','pane-bootstrap','supabase-auth','loader'].map(n=>`assets/js/${n}.js`)]){
    const dest=join(stage,path);await mkdir(dirname(dest),{recursive:true});await cp(path,dest,{recursive:true});
  }
  await rm('_site',{recursive:true,force:true});await rename(stage,'_site');
  console.log('Node deployment only: run node _site/scripts/serve.mjs behind the HTTPS proxy. Do not serve _site as static files.');
}finally{await rm(stage,{recursive:true,force:true});}
