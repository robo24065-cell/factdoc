// Build a self-contained offline WebGL viewer HTML from converted OBJ(+texture) models.
// Usage: node make_viewer.js <out.html> <title> "label::obj[::tex]" ["label2::obj2[::tex2]"] ...
'use strict';
const fs = require('fs');

function parseObj(txt) {
  const vs = [], vts = [], vns = [], pos = [], uv = [], nrm = [];
  for (const ln of txt.split(/\r?\n/)) {
    const t = ln.trim(); if (!t || t[0] === '#') continue;
    const p = t.split(/\s+/);
    if (p[0] === 'v') vs.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'vt') vts.push([+p[1], +p[2]]);
    else if (p[0] === 'vn') vns.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') {
      const idx = p.slice(1).map(s => { const a = s.split('/'); return { v: +a[0] - 1, t: a[1] ? +a[1] - 1 : -1, n: a[2] ? +a[2] - 1 : -1 }; });
      for (let k = 1; k + 1 < idx.length; k++) for (const q of [idx[0], idx[k], idx[k + 1]]) {
        const v = vs[q.v] || [0, 0, 0]; pos.push(v[0], v[1], v[2]);
        const tt = (q.t >= 0 && vts[q.t]) ? vts[q.t] : [0, 0]; uv.push(tt[0], tt[1]);
        const nn = (q.n >= 0 && vns[q.n]) ? vns[q.n] : [0, 0, 1]; nrm.push(nn[0], nn[1], nn[2]);
      }
    }
  }
  return { pos, uv, nrm };
}
function fit(m) {
  const pos = m.pos;
  let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let i = 0; i < pos.length; i += 3) for (let j = 0; j < 3; j++) { const v = pos[i + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  const center = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const rad = 0.5 * Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const r = (a) => a.map(v => +v.toFixed(4));
  return { pos: r(pos), uv: r(m.uv), nrm: r(m.nrm), count: pos.length / 3, center: r(center), dist: +(rad * 3.2).toFixed(4), tris: pos.length / 9 };
}
const dataUrl = (p) => { try { return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64'); } catch (e) { return null; } };

const args = process.argv.slice(2);
const out = args[0], title = args[1];
let specs = args.slice(2);
if (specs[0] === '--manifest') specs = fs.readFileSync(specs[1], 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
const models = [];
for (const spec of specs) {
  const [label, objspec, texp] = spec.split('::');          // objspec may be "a.obj+b.obj" to merge parts
  const merged = { pos: [], uv: [], nrm: [] };
  for (const op of objspec.split('+')) { const m = parseObj(fs.readFileSync(op, 'utf8')); merged.pos.push(...m.pos); merged.uv.push(...m.uv); merged.nrm.push(...m.nrm); }
  const fm = fit(merged);
  fm.label = label; fm.tex = texp ? dataUrl(texp) : null;
  models.push(fm);
  console.log(`  + ${label}  tris=${fm.tris} tex=${fm.tex ? 'yes' : 'no'}`);
}

const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  html,body{margin:0;height:100%;background:#15171c;color:#e7e7ea;font-family:system-ui,'Malgun Gothic',sans-serif;overflow:hidden}
  #c{display:block;width:100vw;height:100vh;cursor:grab}#c:active{cursor:grabbing}
  #ui{position:fixed;top:12px;left:12px;background:rgba(25,28,34,.82);backdrop-filter:blur(6px);padding:12px 14px;border-radius:10px;font-size:13px;line-height:1.7;max-width:260px;box-shadow:0 4px 20px rgba(0,0,0,.4)}
  #ui h1{font-size:14px;margin:0 0 8px}select,button{font:inherit;background:#2a2e38;color:#e7e7ea;border:1px solid #3a3f4b;border-radius:6px;padding:5px 8px;margin:2px 0;width:100%}
  button{cursor:pointer}button:hover{background:#343a46}label{display:block;margin-top:6px;color:#9aa0ab;font-size:11px;letter-spacing:.3px}
  .row{display:flex;gap:6px}.row button{width:auto;flex:1}
  #meta{margin-top:8px;color:#8b909b;font-size:11px}
  .hint{position:fixed;bottom:10px;left:12px;color:#5f646e;font-size:11px}
</style></head><body>
<canvas id="c"></canvas>
<div id="ui">
  <h1>${title}</h1>
  <label>모델</label>
  <select id="sel"></select>
  <label>세로축(Up)</label>
  <div class="row"><button id="upY">Y-up</button><button id="upZ">Z-up</button></div>
  <div class="row"><button id="spin">⏸ 회전정지</button><button id="wire">와이어</button></div>
  <div id="meta"></div>
</div>
<div class="hint">드래그=회전 · 휠=확대/축소</div>
<script>
const MODELS = ${JSON.stringify(models)};
const gl = document.getElementById('c').getContext('webgl', {antialias:true, preserveDrawingBuffer:true});
const cv = gl.canvas;
function sh(t,s){const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw gl.getShaderInfoLog(o);return o;}
const prog=gl.createProgram();
gl.attachShader(prog,sh(gl.VERTEX_SHADER,\`attribute vec3 aPos;attribute vec2 aUv;attribute vec3 aNrm;uniform mat4 uMVP;uniform mat4 uRot;varying vec2 vUv;varying vec3 vN;void main(){gl_Position=uMVP*vec4(aPos,1.0);vUv=aUv;vN=mat3(uRot)*aNrm;}\`));
gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,\`precision mediump float;varying vec2 vUv;varying vec3 vN;uniform sampler2D uTex;uniform int uHas;uniform int uWire;void main(){vec3 N=normalize(vN);vec3 L=normalize(vec3(0.5,0.8,0.65));float d=max(dot(N,L),0.0);float amb=0.42;vec3 base=uWire==1?vec3(0.55,0.8,0.95):(uHas==1?texture2D(uTex,vec2(vUv.x,1.0-vUv.y)).rgb:vec3(0.78,0.79,0.83));gl_FragColor=vec4(base*(amb+(1.0-amb)*d),1.0);}\`));
gl.linkProgram(prog);gl.useProgram(prog);
const A={pos:gl.getAttribLocation(prog,'aPos'),uv:gl.getAttribLocation(prog,'aUv'),nrm:gl.getAttribLocation(prog,'aNrm')};
const U={mvp:gl.getUniformLocation(prog,'uMVP'),rot:gl.getUniformLocation(prog,'uRot'),tex:gl.getUniformLocation(prog,'uTex'),has:gl.getUniformLocation(prog,'uHas'),wire:gl.getUniformLocation(prog,'uWire')};
const bPos=gl.createBuffer(),bUv=gl.createBuffer(),bNrm=gl.createBuffer();
gl.enable(gl.DEPTH_TEST);
// mat4 helpers (column-major)
function persp(f,a,n,fa){const t=1/Math.tan(f/2);return [t/a,0,0,0, 0,t,0,0, 0,0,(fa+n)/(n-fa),-1, 0,0,2*fa*n/(n-fa),0];}
function mul(a,b){const o=new Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+r]*b[c*4+k];o[c*4+r]=s;}return o;}
function rotY(t){const c=Math.cos(t),s=Math.sin(t);return [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];}
function rotX(t){const c=Math.cos(t),s=Math.sin(t);return [1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1];}
function trans(x,y,z){return [1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1];}
let cur, tex=gl.createTexture(), state={yaw:0.6,pitch:-0.3,spin:true,up:'Y',wire:false,zoom:1};
function setModel(i){
  cur=MODELS[i];
  gl.bindBuffer(gl.ARRAY_BUFFER,bPos);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(cur.pos),gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER,bUv);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(cur.uv),gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER,bNrm);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(cur.nrm),gl.STATIC_DRAW);
  if(cur.tex){const img=new Image();img.onload=()=>{gl.bindTexture(gl.TEXTURE_2D,tex);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);cur._t=true;};img.src=cur.tex;}else cur._t=false;
  document.getElementById('meta').textContent=cur.tris.toLocaleString()+' 삼각형 · '+(cur.tex?'텍스처 적용':'텍스처 없음');
}
function draw(){
  if(state.spin)state.yaw+=0.006;
  const w=cv.clientWidth,h=cv.clientHeight;if(cv.width!==w){cv.width=w;cv.height=h;}
  gl.viewport(0,0,cv.width,cv.height);gl.clearColor(0.082,0.09,0.11,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  const P=persp(45*Math.PI/180,cv.width/cv.height,0.01,100000);
  const d=cur.dist*state.zoom;
  const view=trans(0,0,-d);
  let R=mul(rotX(state.pitch),rotY(state.yaw));
  if(state.up==='Z')R=mul(R,rotX(-Math.PI/2));
  const model=mul(R,trans(-cur.center[0],-cur.center[1],-cur.center[2]));
  const mvp=mul(P,mul(view,model));
  gl.uniformMatrix4fv(U.mvp,false,new Float32Array(mvp));
  gl.uniformMatrix4fv(U.rot,false,new Float32Array(R));
  gl.bindBuffer(gl.ARRAY_BUFFER,bPos);gl.enableVertexAttribArray(A.pos);gl.vertexAttribPointer(A.pos,3,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,bUv);gl.enableVertexAttribArray(A.uv);gl.vertexAttribPointer(A.uv,2,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER,bNrm);gl.enableVertexAttribArray(A.nrm);gl.vertexAttribPointer(A.nrm,3,gl.FLOAT,false,0,0);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);gl.uniform1i(U.tex,0);
  gl.uniform1i(U.has,cur._t?1:0);gl.uniform1i(U.wire,state.wire?1:0);
  if(state.wire)for(let i=0;i<cur.count;i+=3)gl.drawArrays(gl.LINE_LOOP,i,3);
  else gl.drawArrays(gl.TRIANGLES,0,cur.count);
  requestAnimationFrame(draw);
}
const sel=document.getElementById('sel');
MODELS.forEach((m,i)=>{const o=document.createElement('option');o.value=i;o.textContent=m.label;sel.appendChild(o);});
sel.onchange=()=>setModel(+sel.value);
document.getElementById('spin').onclick=e=>{state.spin=!state.spin;e.target.textContent=state.spin?'⏸ 회전정지':'▶ 회전시작';};
document.getElementById('wire').onclick=()=>state.wire=!state.wire;
document.getElementById('upY').onclick=()=>state.up='Y';
document.getElementById('upZ').onclick=()=>state.up='Z';
let drag=false,lx,ly;
cv.onmousedown=e=>{drag=true;lx=e.clientX;ly=e.clientY;state.spin=false;document.getElementById('spin').textContent='▶ 회전시작';};
window.onmouseup=()=>drag=false;
window.onmousemove=e=>{if(!drag)return;state.yaw+=(e.clientX-lx)*0.01;state.pitch+=(e.clientY-ly)*0.01;lx=e.clientX;ly=e.clientY;};
cv.onwheel=e=>{e.preventDefault();state.zoom*=e.deltaY>0?1.1:0.9;state.zoom=Math.max(0.2,Math.min(6,state.zoom));};
setModel(0);draw();
</script></body></html>`;
fs.writeFileSync(out, html);
console.log(`wrote ${out}  (${(html.length / 1024).toFixed(0)} KB, ${models.length} models)`);
