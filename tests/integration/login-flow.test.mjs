import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {authService} from '../../scripts/auth-service.mjs';

async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`;}
async function close(server){await new Promise(resolve=>server.close(resolve));}
test('HTTP login, session recovery after restart, local logout and expired cookie rejection',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'trading-login-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let credentials;
  const provider=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    if(req.url==='/auth/v1/token?grant_type=password'){
      credentials=JSON.parse(raw);
      if(credentials.password!=='fixture')return res.writeHead(400).end('{"error_code":"invalid_grant"}');
      return res.end(JSON.stringify({user:{id:'test-user'},access_token:'private-access',refresh_token:'private-refresh',expires_at:Date.now()/1000+3600}));
    }
    res.writeHead(req.url.startsWith('/auth/v1/logout')?503:404).end('{}');
  });
  const url=await listen(provider);t.after(()=>close(provider));
  let service;const server=createServer((req,res)=>service.handle(req,res,req.url));
  const origin=await listen(server);t.after(()=>close(server));
  const boot=()=>authService({origin,url,key:'fixture-key',secure:false,sessionDir:dir});
  service=boot();t.after(()=>service.close());
  const post=(path,data={},cookie='',source=origin)=>fetch(origin+'/auth/'+path,{method:'POST',headers:{origin:source,'content-type':'application/json',cookie},body:JSON.stringify(data)});
  assert.equal((await post('session')).status,401);
  assert.equal((await post('login',{},'','https://other.invalid')).status,403);
  assert.equal((await post('login',{email:'a@test.invalid',password:'wrong'})).status,401);
  for(let i=0;i<10;i++)assert.equal((await post('login',{email:'limited@test.invalid',password:'wrong'})).status,401);
  const limited=await post('login',{email:'LIMITED@test.invalid',password:'fixture'});
  assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
  // Sharing an IP with a throttled account must not lock this user out.
  const login=await post('login',{email:'a@test.invalid',password:'fixture'});assert.equal(login.status,200);
  assert.equal(credentials.email,'a@test.invalid');assert.equal(login.headers.get('cache-control'),'no-store');
  const set=login.headers.get('set-cookie');assert.match(set,/HttpOnly/);assert.match(set,/SameSite=Strict/);
  const cookie=set.split(';')[0];const session=await login.json();assert.deepEqual(Object.keys(session).sort(),['remaining','uid']);
  service.close();service=boot();const recovered=await (await post('session',{},cookie)).json();assert.equal(recovered.uid,'test-user');assert.ok(recovered.remaining<=session.remaining);
  const out=await post('logout',{},cookie);assert.deepEqual(await out.json(),{revoked:false});assert.match(out.headers.get('set-cookie'),/Max-Age=0/);
  service.close();service=boot();assert.equal((await post('session',{},cookie)).status,401);
});
