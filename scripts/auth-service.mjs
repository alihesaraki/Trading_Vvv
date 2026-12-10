import { randomBytes, createHash } from 'node:crypto';
import {sessionStore} from './session-store.mjs';
export const MAX_AGE = 100 * 3600_000;
const fail = (status, message) => Object.assign(new Error(message), {status});
export function authService({url, key, origin, trustProxy = false, now = Date.now, send = fetch, sessionDir, keyDir}) {
  const sessions = sessionStore(sessionDir, now, keyDir), name = '__Host-trading';
  const limits = new Map();
  function bucket(id){
    let b=limits.get(id);if(!b || b.end<=now()){b={end:now()+60000,count:0};limits.set(id,b);}return b;
  }
  function sweep() { for(const [ip,b] of limits) if(b.end<=now())limits.delete(ip); if(sessions.sweep)sessions.sweep();else for (const [id,s] of sessions) if (s.until <= now()) sessions.delete(id); }
  const gc = setInterval(() => { try { sweep(); } catch (error) { console.warn('Session cleanup deferred:', error.code); } }, 60000); gc.unref();
  const cookie = (v,age) => `${name}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}; Secure`;
  async function api(path, body, token) {
    const r = await send(url+'/auth/v1/'+path,{method: body === undefined ? 'GET':'POST',headers:{apikey:key,'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},body:body === undefined ? undefined:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
    if (!r.ok) {
      if(r.status===429){const raw=r.headers.get('retry-after'); const seconds=raw && (/^\d+$/.test(raw)?Number(raw):(Date.parse(raw)-now())/1000);throw Object.assign(fail(429,'Too many attempts'),{retryAfter:Math.min(86400,Math.max(1,Math.ceil(seconds||60)))});}
      const code=(await r.json().catch(()=>({})))?.error_code;
      const transient=code==='request_timeout' || code==='unexpected_failure' || code==='hook_timeout';
      const rejected=!transient && (r.status===401 || (r.status===403 && ['bad_jwt','session_not_found','user_banned','user_not_found'].includes(code)) || (r.status===400 && (path.endsWith('=password') || ['invalid_grant','refresh_token_not_found','refresh_token_already_used','session_not_found'].includes(code))));
      throw fail(rejected?401:503,'Authentication unavailable');
    }
    return r.status === 204 ? {} : JSON.parse(await r.text() || '{}');
  }
  function lookup(req) {
    const id = (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
    const s = sessions.get(id); return s && s.until > now() ? s : null;
  }
  async function verify(s) {
    if(now()-s.verifiedAt<120000 && s.tokens.expires_at*1000>now()+30000)return;
    const lease=randomBytes(16).toString('hex');
    if(sessions.claim){
      while(!sessions.claim(s.id,lease)){
        s=sessions.get(s.id);if(!s)throw fail(401,'Session ended');
        if(now()-s.verifiedAt<120000 && s.tokens.expires_at*1000>now()+30000)return;
        await new Promise(done=>setTimeout(done,100));
      }
      s=sessions.get(s.id);if(!s)throw fail(401,'Session ended');
    }
    if (!s.pending) s.pending = (async()=>{
      async function refresh(){const n=await api('token?grant_type=refresh_token',{refresh_token:s.tokens.refresh_token}); if (!n.access_token || !n.refresh_token)throw fail(503,'Invalid provider response'); s.tokens=n; if(sessions.save)sessions.save(s.id,{...s,pending:undefined},lease);}
      if ((s.tokens.expires_at || 0)*1000 <= now()+30000) await refresh();
      const user=await api('user',undefined,s.tokens.access_token);
      if(!user?.id)throw fail(503,'Invalid provider response');
      if(user.id !== s.uid) throw fail(401,'Account changed');
      s.verifiedAt=now();sessions.save?.(s.id,{...s,pending:undefined},lease);
    })().catch(e=>{if(e.status===401) sessions.delete(s.id); else if(now()-s.verifiedAt<300000)return; throw e;}).finally(()=>{s.pending=null;sessions.release?.(s.id,lease);});
    await s.pending;
  }
  async function handle(req,res,path){
    const reply=(status,obj,extra={})=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...extra}).end(JSON.stringify(obj));
    try {
      if(req.method!=='POST')return reply(405,{});
      if(req.headers.origin!==origin || req.headers['sec-fetch-site']==='cross-site')return reply(403,{error:'origin'});
      if((req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return reply(415,{});
      let s=lookup(req);
      if(path==='/auth/logout') {
        if(s) sessions.delete(s.id);
        let revoked=true;
        if(s) try {await s.pending?.catch(()=>{}); await api('logout?scope=local',{},s.tokens.access_token);} catch {revoked=false;}
        return reply(200,{revoked},{'Set-Cookie':cookie('',0)});
      }
      if(path==='/auth/login') {
        const ip=(trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket?.remoteAddress || 'local';
        const network=bucket('ip:'+ip);
        const limited=b=>reply(429,{}, {'Retry-After':String(Math.max(1,Math.ceil((b.end-now())/1000)))});
        // Keep a broad shared-IP ceiling even for malformed requests and changing usernames.
        if(++network.count>120)return limited(network);
        let size=0; const parts=[]; for await(const chunk of req){const part=Buffer.from(chunk); if((size+=part.length)>8192)return reply(413,{});parts.push(part);}
        let data;try{data=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return reply(400,{});}
        if(typeof data?.email!=='string'||typeof data.password!=='string')return reply(400,{});
        const email=data.email.trim();if(!email || !data.password)return reply(400,{});
        const digest = createHash('sha256').update(email.toLowerCase()).digest('hex');
        const global = bucket('account:' + digest);
        if (sessions.reserve ? !sessions.reserve(digest, 30) : global.count >= 30) return limited(global);
        global.count++;
        const account=bucket(createHash('sha256').update(JSON.stringify([ip,email.toLowerCase()])).digest('hex'));
        if(account.count>=10)return limited(account);
        account.count++; // reserve before awaiting provider, including simultaneous submissions
        let tokens;
        try{tokens=await api('token?grant_type=password',{email,password:data.password});}
        catch(e){if(e.status!==401)account.count--;throw e;}
        account.count--;
        if(!tokens.user?.id || !tokens.access_token || !tokens.refresh_token) throw fail(503,'Invalid provider response');
        if(s){sessions.delete(s.id); await s.pending?.catch(()=>{}); try{await api('logout?scope=local',{},s.tokens.access_token);}catch{/* local session already invalid */}}
        s={verifiedAt:now(),id:randomBytes(32).toString('hex'),uid:tokens.user.id,until:now()+MAX_AGE,tokens}; sessions.set(s.id,s);
        return reply(200,{uid:s.uid,remaining:MAX_AGE},{'Set-Cookie':cookie(s.id,MAX_AGE/1000)});
      }
      if(path!=='/auth/session')return reply(404,{});
      if(!s)return reply(401,{}); // A stale check must not clear a newer login cookie.
      await verify(s);
      if(lookup(req)?.id!==s.id)return reply(401,{});
      return reply(200,{uid:s.uid,remaining:s.until-now()});
    }catch(e){return reply(e.status || 503,{},e.retryAfter?{'Retry-After':String(e.retryAfter)}:{});}
  }
  return {handle,lookup,authorized:async req=>{const s=lookup(req);if(!s)return false;await verify(s);return lookup(req)?.id===s.id;},close:()=>{clearInterval(gc);sessions.close?.();}};
}
