/* Provider tokens remain server-side. */
(() => {
  const $=id=>document.getElementById(id), gate=$('authGate'), form=$('authCard'), msg=$('authMessage'), submit=$('authSubmit'), status=$('authStatus');
  if(!gate||!form||!msg||!submit||!status||!$('authEmail')||!$('authPassword')||!document.body)return;
  const signal='trading.auth.change.v3';
  let uid='',deadline=0,timer,retry,delay=1000,epoch=0,busy=false,again=false,signing=false,logoutPending=false,exiting=false,expired=false,last={state:'waiting',text:'Checking session…'};
  let host;try{if(parent!==window && parent.location.origin===location.origin && /^[1-3]$/.test(new URLSearchParams(location.search).get('pane')) && typeof parent.tradingAuthState==='function')host=parent;}catch{}
  window.tradingAuthState=()=>({...last});
  function publish(state,text){last={state,text,uid,deadline};dispatchEvent(new Event('trading-auth-state'));}
  function waiting(text){document.body.classList.remove('authenticated');gate.classList.remove('show');status.textContent=text;status.hidden=false;submit.disabled=true;publish('waiting',text);}
  function lock(text){status.hidden=true;document.body.classList.remove('authenticated');gate.classList.add('show');msg.textContent=text;submit.disabled=!!host;publish('locked',text);}
  function expire(){expired=true;clearTimeout(timer);lock('Session expired.');}
  async function api(path,data={}){const r=await fetch('/auth/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(40000)});if(!r.ok)throw Object.assign(new Error(),{status:r.status,retryAfter:Number(r.headers.get('retry-after'))||60});return r.json();}
  function activate(s){
    if(typeof s?.uid!=='string'||!s.uid||!Number.isFinite(s.remaining)||s.remaining<=0||s.remaining>100*3600_000)throw Error('Invalid session');
    if(uid && (expired||uid!==s.uid)){location.reload();return;}
    deadline=Date.now()+s.remaining;clearTimeout(timer);if(!host)timer=setTimeout(expire,s.remaining);
    if(!uid){uid=s.uid;const scope=window.tradingScope='trading.user:'+encodeURIComponent(uid)+':';
      addEventListener('storage',e=>{if(!e.isTrusted||e.key===signal)return;e.stopImmediatePropagation();if(typeof e.key==='string'&&e.key.startsWith(scope))dispatchEvent(new StorageEvent('storage',{key:e.key.slice(scope.length),oldValue:e.oldValue,newValue:e.newValue}));},true);
      const loader=document.createElement('script');loader.src='assets/js/loader.js';loader.onerror=()=>waiting('Application failed to load. Reload to retry.');document.body.appendChild(loader);
    }
    status.hidden=true;gate.classList.remove('show');document.body.classList.add('authenticated');publish('active');
  }
  function start(s){try{activate(s);}catch{waiting('Invalid application state. Reload to retry.');}}
  function follow(){const s=host.tradingAuthState();if(s.state==='active'&&s.deadline>Date.now())start({uid:s.uid,remaining:s.deadline-Date.now()});else if(s.state==='locked'){expired=!!uid;lock(s.text);}else waiting(s.text||'Checking session…');}
  async function check(){if(host)return follow();if(signing||exiting||logoutPending)return;if(busy){again=true;return;}busy=true;const g=epoch;clearTimeout(retry);
    try{const s=await api('session');if(g===epoch){delay=1000;start(s);}}
    catch(e){if(g!==epoch)return;if(e.status===401){if(uid)expire();else lock('');}else if(e.status===403){waiting('Request origin rejected. Open the configured site address.');}else{if(!uid)waiting('Cannot verify session. Retrying…');retry=setTimeout(check,delay);delay=Math.min(delay*2,30000);}}
    finally{busy=false;if(again){again=false;check();}}
  }
  let channel;try{channel=new BroadcastChannel(signal);localStorage.removeItem('trading.supabase.session.v1');}catch{}
  function notify(){channel?.postMessage('changed');try{localStorage.setItem(signal,crypto.randomUUID());}catch{}}
  async function logout(){if(host)return host.tradingLogout();if(exiting)return;logoutPending=true;exiting=true;++epoch;clearTimeout(timer);clearTimeout(retry);const button=$('authLogout');if(button)button.disabled=true;waiting('Signing out…');
    async function perform(){for(let i=0;;i++){try{const r=await api('logout');notify();if(!r.revoked)alert('Local sign-out complete. Provider sign-out was not confirmed.');location.reload();return;}catch(e){if(i>=2||(e.status && e.status<500))throw e;await new Promise(ok=>setTimeout(ok,1000*2**i));}}}
    try{if(navigator.locks)await navigator.locks.request(signal,perform);else await perform();}
    catch{waiting('Sign-out not confirmed. Check your connection. ');const retryButton=document.createElement('button');retryButton.type='button';retryButton.textContent='Retry sign-out';retryButton.onclick=logout;status.appendChild(retryButton);}
    finally{exiting=false;if(button)button.disabled=false;}
  }
  window.tradingLogout=logout;
  form.addEventListener('submit',async e=>{e.preventDefault();if(host||submit.disabled||exiting||signing)return;signing=true;submit.disabled=true;++epoch;const password=$('authPassword').value;$('authPassword').value='';try{const s=await api('login',{email:$('authEmail').value.trim(),password});notify();start(s);}catch(err){lock(err.status===401?'Email or password was not accepted.':err.status===429?`Too many attempts. Try again in ${err.retryAfter} seconds.`:'Sign-in unavailable. Try again.');}finally{signing=false;submit.disabled=false;}});
  $('pop')?.addEventListener('click',e=>{if(e.target.closest?.('#authLogout'))logout();});
  if(host){host.addEventListener('trading-auth-state',follow);addEventListener('unload',()=>host.removeEventListener('trading-auth-state',follow));follow();return;}
  const changed=()=>{++epoch;check();};if(channel)channel.onmessage=changed;addEventListener('storage',e=>{if(e.key===signal)changed();});addEventListener('pageshow',e=>{if(e.persisted)changed();});document.addEventListener('visibilitychange',()=>{if(!document.hidden)check();});addEventListener('online',check);setInterval(check,60000);waiting('Checking session…');check();
})();
