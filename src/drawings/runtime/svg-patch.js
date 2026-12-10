import { textBox } from './primitives.js';
const ns = 'http://www.w3.org/2000/svg';
const num = n => Number.isFinite(n) ? +n.toFixed(2) : 0;
const dash = { dashed:'8 5', dotted:'2 4' };
// A drawing owns its group; within a group primitives occupy stable slots.
export function patch(group, specs) {
  let node = group.firstElementChild;
  for (const [tag, attrs, content] of specs) {
    if (node?.localName !== tag) {
      const next = document.createElementNS(ns, tag);
      if (node) node.replaceWith(next); else group.append(next);
      node = next;
    }
    for (let i=node.attributes.length-1;i>=0;i--) {
      const key=node.attributes[i].name;
      if (attrs[key] == null) node.removeAttribute(key);
    }
    for (const [key,v] of Object.entries(attrs)) if (v != null && node.getAttribute(key) !== String(v)) node.setAttribute(key,v);
    if (typeof content === 'string') { if (node.textContent !== content) node.textContent = content; }
    else if (content) patch(node,content);
    node = node.nextElementSibling;
  }
  while (node) { const next=node.nextElementSibling; node.remove(); node=next; }
}
export function shapes(prims) {
  const out=[];
  for (const p of prims) {
    const opacity=p.op == null ? null : num(+p.op);
    const a=p.stroke ? {stroke:p.stroke,'stroke-width':num(+p.w||1),'stroke-dasharray':dash[p.dash], 'stroke-linejoin':'round','stroke-linecap':'round',opacity} : {stroke:'none',opacity};
    if (p.k!=='line') Object.assign(a,{fill:p.fill||'none','fill-opacity':p.fill ? num(+(p.fo??0.15)) : null});
    switch(p.k) {
      case 'line': {
        const dpr=globalThis.devicePixelRatio||1, width=Math.round((+p.w||1)*dpr);
        const snap=v=>(Math.round(v*dpr-width/2)+width/2)/dpr;
        const x=p.a.x===p.b.x?snap:p=>p, y=p.a.y===p.b.y?snap:p=>p;
        out.push(['line',{...a,x1:num(x(p.a.x)),y1:num(y(p.a.y)),x2:num(x(p.b.x)),y2:num(y(p.b.y))}]);break;
      }
      case 'poly': out.push([p.closed?'polygon':'polyline',{...a,points:p.pts.map(q=>`${num(q.x)},${num(q.y)}`).join(' ')}]); break;
      case 'rect': out.push(['rect',{...a,x:num(p.r.x),y:num(p.r.y),width:num(p.r.w),height:num(p.r.h)}]); break;
      case 'ell': out.push(['ellipse',{...a,cx:num(p.c.x),cy:num(p.c.y),rx:num(Math.abs(p.rx)),ry:num(Math.abs(p.ry)),transform:p.rot?`rotate(${num(p.rot)} ${num(p.c.x)} ${num(p.c.y)})`:null}]); break;
      case 'path': out.push(['path',{...a,d:p.d}]); break;
      case 'text': {
        const b=textBox(p), anchor=p.anchor??'start';
        if(p.bg) out.push(['rect',{x:num(b.x),y:num(b.y),width:num(b.w),height:num(b.h),rx:3,fill:p.bg,stroke:p.stroke,'stroke-width':p.stroke?num(+p.w||1):null,opacity}]);
        const x=num(anchor==='start'?b.x+b.pad:anchor==='end'?b.x+b.w-b.pad:b.x+b.w/2);
        out.push(['text',{x,'text-anchor':anchor,fill:p.color??'#d1d4dc','font-size':b.size,'font-weight':p.bold?'700':null,opacity}, b.lines.map((s,i)=>['tspan',{x,y:num(b.y+b.pad+b.size*.85+i*(b.size+3))},s])]); break;
      }
    }
  }
  return out;
}
