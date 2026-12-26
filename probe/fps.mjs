import {chromium} from "../scripts/proof-browser.mjs";
import {readFileSync,readdirSync} from "node:fs"; import {execSync} from "node:child_process";
const args=JSON.parse(process.argv[2]); const [w,h,d]=(process.argv[3]||"1280x720x2").split("x").map(Number);
const url=process.argv[4];
const b=await chromium.launch({args}); const c=await b.newContext({viewport:{width:w,height:h},deviceScaleFactor:d}); const p=await c.newPage();
await p.goto(url); await p.getByRole("button",{name:"Play with bots",exact:true}).click().catch(()=>{}); await p.waitForTimeout(6000);
const gpu=execSync(`pgrep -f -- "[-]-type=gpu-process" | tail -1`).toString().trim();
const snap=()=>Object.fromEntries(readdirSync(`/proc/${gpu}/task`).map(t=>{const s=readFileSync(`/proc/${gpu}/task/${t}/stat`,"utf8");const i=s.lastIndexOf(")");const f=s.slice(i+2).split(" ");return [t,[s.slice(s.indexOf("(")+1,i),+f[11]+ +f[12]]]}));
const n0=await p.evaluate(()=>{window.__f=0;const t=()=>{window.__f++;requestAnimationFrame(t)};requestAnimationFrame(t);return 0});
const a=snap(),t0=Date.now(); await p.waitForTimeout(8000); const z=snap(),el=(Date.now()-t0)/1000;
console.log(process.argv[2],w,h,d,"fps",(await p.evaluate(()=>window.__f)/el).toFixed(2),"renderer",await p.evaluate(()=>{const g=document.createElement("canvas").getContext("webgl2");const e=g?.getExtension("WEBGL_debug_renderer_info");return e&&g.getParameter(e.UNMASKED_RENDERER_WEBGL)}),
 Object.entries(z).map(([t,[n,v]])=>[n,((v-(a[t]?.[1]??0))/el).toFixed(0)]).filter(x=>+x[1]>3).map(x=>x.join(":")).join(" "));
await b.close();
