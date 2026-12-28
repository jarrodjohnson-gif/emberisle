// Scratch for the chunk-fail-prove random failure: section 7 on its own, many times, with every navigation, refusal and self-reload logged.
// Not a proof and not for main. After npm run build: FAST=1 PAR=8 RUNS=600 node scripts/zz-chunk-fail-trace.mjs (ALL=1 prints every run).
import { chromium } from "./proof-browser.mjs";
import { preview } from "vite";
import {spawn} from "node:child_process";
const host=spawn(process.execPath,["--import","./register.mjs","host.mjs"],{cwd:new URL("../server/",import.meta.url),env:{...process.env,PORT:"0",ROOMS_DIR:"/tmp/zz-rooms",RESULTS_DIR:"/tmp/zz-rooms/results"}});
process.on("exit",()=>host.kill());
const hp=await new Promise(r=>host.stdout.on("data",d=>{const m=String(d).match(/listening (\d+)/);if(m)r(m[1])}));
const rate=Number(process.env.RATE||1), runs=Number(process.env.RUNS||3);
const s=await preview({preview:{host:"127.0.0.1",port:8119,strictPort:true},logLevel:"error"});
const b=await chromium.launch({paintBoard:!process.env.FAST,args:["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
const PAR=Number(process.env.PAR||6);let n=0,bad=0;
await Promise.all(Array.from({length:PAR},async()=>{while(n<runs){const my=n++;const D=(my%30)*200;const buf=[];const console={log:(...a)=>buf.push(a.join(" "))};
 const page=await b.newPage({viewport:{width:1280,height:720}});const t0=Date.now();const log=(...a)=>console.log(String(Date.now()-t0).padStart(6),...a);
 let broken=true,loads=0,blocked=0;
 if(rate>1){const c=await page.context().newCDPSession(page);await c.send("Emulation.setCPUThrottlingRate",{rate});}
 page.on("load",()=>{loads++;log("LOAD",loads)});
 page.on("framenavigated",f=>log("nav",f.url().slice(21)));
 page.on("console",m=>{const x=m.text();if(x.startsWith("ZZ"))log("  ",x)});
 page.on("request",q=>{if(q.isNavigationRequest()||q.method()==="HEAD")log("req",q.method(),q.url().slice(21,90))});
 page.on("requestfailed",q=>log("failed",q.url().slice(21,90),q.failure()?.errorText));
 await page.addInitScript(()=>{localStorage.setItem("emberisle-name","Wren");
  addEventListener("vite:preloadError",e=>console.log("ZZ preloadError",String(e.payload).slice(0,120),"list",sessionStorage.getItem("emberisle-chunk-reloaded")));
  addEventListener("beforeunload",()=>console.log("ZZ beforeunload list",sessionStorage.getItem("emberisle-chunk-reloaded")));});
 await page.route(/\/assets\/online-[A-Za-z0-9_-]{8}\.js/,x=>{if(!broken)return x.continue();blocked++;log("blocked",blocked);return x.abort("failed")});
 let docs=0;page.on("request",q=>{if(q.isNavigationRequest())docs++});await page.route("**/*",async x=>{if(x.request().method()!=="HEAD")return x.fallback();const d=docs;await x.continue().catch(()=>{});log("HEAD let go doc",d,"after",D)});
 const title=()=>page.getByRole("button",{name:"Play with bots",exact:true}).waitFor({timeout:60000});
 const until=async c=>{while(!c())await new Promise(z=>setTimeout(z,50))};
 try{
 await page.goto("http://127.0.0.1:8119/?host=ws://127.0.0.1:"+hp+"&watch=K7QP");
 await title();await until(()=>loads>=2);await title();await until(()=>blocked>=2);log("proof: blocked>=2");
 const inp=page.locator('input[aria-label="Join code"]');log("kept",await inp.inputValue());broken=false;await page.waitForTimeout(1200);
 const w=page.waitForResponse(x=>/online-/.test(x.url())&&x.ok(),{timeout:10000});w.catch(()=>{});
 await page.getByRole("button",{name:"Host a table"}).hover();await w;log("retried");
 await inp.fill("ZZZZ");await page.getByRole("button",{name:"Play with bots",exact:true}).click();
 await page.waitForFunction(()=>window.__emberisle.getState().screen==="play");log("play");
 await page.evaluate(()=>window.__emberisle.getState().goTitle());await title();log("title again");
 await page.evaluate(()=>location.search);await page.waitForTimeout(700);log("quiet; loads",loads);
 }catch(e){log("ERR",e.message.split("\n")[0])}
 await page.close();if(process.env.ALL||loads!==2||buf.filter(x=>x.includes("preloadError")).length!==2||buf.filter(x=>x.includes("list null")).length!==1||buf.some(x=>x.includes("ERR "))){bad++;globalThis.console.log(buf.join("\n")+"\n---")}
}}));console.log("runs",n,"bad",bad);
await b.close();await s.close();process.exit(0);
