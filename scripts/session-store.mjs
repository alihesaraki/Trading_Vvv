import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, realpathSync, readFileSync, writeFileSync, linkSync, unlinkSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';

export function sessionStore(dir, now, keyDir = dir){
  if(!dir)return new Map();
  mkdirSync(dir,{recursive:true,mode:0o700});
  const info=lstatSync(dir);
  if(!info.isDirectory() || realpathSync(dir)!==resolve(dir) || (process.getuid && (info.uid!==process.getuid() || (info.mode&0o077))))throw Error('Session directory must be private, owned by the service and free of symlinks');
  if (keyDir !== dir && !process.env.TRADING_SESSION_KEY) {
    mkdirSync(keyDir,{recursive:true,mode:0o700});
    const k=lstatSync(keyDir);
    if(!k.isDirectory() || realpathSync(keyDir)!==resolve(keyDir) || (process.getuid && (k.uid!==process.getuid() || (k.mode&0o077))))throw Error('Unsafe key directory');
  }
  const filename=join(keyDir,'session.key');
  let key;
  if(process.env.TRADING_SESSION_KEY){key=Buffer.from(process.env.TRADING_SESSION_KEY,'base64');}
  else {
    if(!readdirSync(keyDir).includes('session.key')){
      const tmp=join(keyDir,randomUUID()+'.key');writeFileSync(tmp,randomBytes(32),{flag:'wx',mode:0o600});
      try{linkSync(tmp,filename);}catch(e){if(e.code!=='EEXIST')throw e;}finally{unlinkSync(tmp);}
    }
    const k=lstatSync(filename);if(!k.isFile() || (process.getuid && (k.uid!==process.getuid() || (k.mode&0o077))))throw Error('Unsafe session key file');
    key=readFileSync(filename);
  }
  if(key.length!==32)throw Error('Expected a 32-byte session key');
  const db=new DatabaseSync(join(dir,'sessions.sqlite'));
  db.exec('PRAGMA busy_timeout=0; CREATE TABLE IF NOT EXISTS login_limits(id TEXT PRIMARY KEY, until INTEGER NOT NULL, count INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, data BLOB NOT NULL, lease TEXT, leaseEnd INTEGER DEFAULT 0)');
  // Legacy plaintext records are invalidated, including malformed records. Never import their tokens.
  for(const f of readdirSync(dir))if(/^[a-f0-9]{64}\.json$|^[a-f0-9-]{36}\.tmp$/.test(f))rmSync(join(dir,f),{force:true});
  function seal(id,s){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(id));const body=Buffer.concat([c.update(JSON.stringify(s)),c.final()]);return Buffer.concat([iv,c.getAuthTag(),body]);}
  return {
    reserve(id,max){const t=now();return db.prepare('INSERT INTO login_limits VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET count=CASE WHEN until<=? THEN 1 ELSE count+1 END, until=CASE WHEN until<=? THEN excluded.until ELSE until END WHERE until<=? OR count<?').run(id,t+60000,t,t,t,max).changes>0;},
    get(id){if(!id)return;const row=db.prepare('SELECT data FROM sessions WHERE id=? AND expires>?').get(id,now());if(!row)return;
      try{const b=Buffer.from(row.data),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAAD(Buffer.from(id));c.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([c.update(b.subarray(28)),c.final()]));}catch{return undefined;}
    },
    set(id,s){db.prepare('INSERT INTO sessions(id,expires,data) VALUES(?,?,?)').run(id,s.until,seal(id,s));},
    claim(id,token){return db.prepare('UPDATE sessions SET lease=?,leaseEnd=? WHERE id=? AND leaseEnd<=?').run(token,now()+30000,id,now()).changes;},
    save(id,s,token){db.prepare('UPDATE sessions SET data=? WHERE id=? AND lease=?').run(seal(id,s),id,token);},
    release(id,token){db.prepare('UPDATE sessions SET lease=NULL,leaseEnd=0 WHERE id=? AND lease=?').run(id,token);},
    delete(id){db.prepare('DELETE FROM sessions WHERE id=?').run(id);},sweep(){db.prepare('DELETE FROM login_limits WHERE until<=?').run(now());db.prepare('DELETE FROM sessions WHERE expires<=?').run(now());},close(){db.close();}
  };
}
