// Four real host seat views + watcher: live public components, constant hidden-point
// reminder, own-private totals, no opponent disclosures, and the normal full win reveal.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from '../server/node_modules/ws/wrapper.mjs';
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from 'vite';
import { createGame } from '../src/lib/game/board.ts';
import { publicScoreBreakdown, publicVP } from '../src/lib/game/rules.ts';
// Sizes with an insets field are the touch sizes with a safe area (Duo, SE-class sideways, 320x568).
const BASE=[[390,844,false],[1280,720,false],[844,390,true]];
const SAFE=[[890,626,false,{top:0,right:0,bottom:20,left:0}],[626,890,false,{top:0,right:0,bottom:20,left:0}],[678,466,false,{top:44,right:0,bottom:20,left:0}],[466,678,false,{top:0,right:44,bottom:20,left:0}],[320,568,false,{top:0,right:0,bottom:0,left:0}],[568,320,false,{top:0,right:44,bottom:0,left:44}]];
// --sizes=base | safe | all (default all): CI may run the two halves as separate legs.
const sizesArg=(process.argv.find(a=>a.startsWith('--sizes='))||'--sizes=all').slice(8);
assert.ok(['base','safe','all'].includes(sizesArg),`--sizes must be base, safe or all, got ${sizesArg}`);
const SIZES=sizesArg==='base'?BASE:sizesArg==='safe'?SAFE:[...BASE,...SAFE];
const port=Number(process.env.VITE_PORT)||0,sockets=[];const wait=ms=>new Promise(r=>setTimeout(r,ms));
let dir,host,hostPort,vite,browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const g=createGame({humans:[{name:'Ember'},{name:'Tide'},{name:'Pine'},{name:'Moss'}],bots:0,seed:559});
g.phase='main';g.rollOff=null;g.current='p0';g.log=[];
const buildings=[['p0','stronghold'],['p0','stronghold'],['p0','outpost'],['p0','outpost'],['p1','outpost'],['p1','outpost'],['p2','stronghold'],['p3','outpost']];
buildings.forEach(([playerId,kind],i)=>g.vertices[i].building={playerId,kind});
g.longestRoad='p1';g.largestArmy='p2';g.players[2].knightsPlayed=3;
g.players.forEach((p,i)=>{p.hidden.vp=[2,1,3,0][i];p.hidden.knight=1;p.resources={timber:0,clay:0,wool:0,grain:6,ore:4};});
const expected=g.players.map(p=>({parts:publicScoreBreakdown(g,p.id),public:publicVP(g,p.id),hidden:p.hidden.vp}));
async function whiteSurface(locator,label){
 const paint=await locator.evaluate(el=>{const s=getComputedStyle(el);return{background:s.backgroundColor,blur:s.backdropFilter};});
 assert.equal(paint.background,/^(?!1280).*player menu$/.test(label)?'rgb(251, 253, 252)':'rgb(255, 255, 255)',`${label}: opaque white surface`);
 assert.equal(paint.blur,'none',`${label}: no backdrop blur`);
}
try{
 dir=mkdtempSync(path.join(tmpdir(),'emberisle-public-score-'));
 for(const code of ['PSAA','PSAB']){
  const game=structuredClone(g);if(code==='PSAB')game.players.forEach(p=>p.hidden.vp=0);
  const seats=game.players.map((p,i)=>({id:`s${i}`,name:p.name,color:p.color,ready:true,pid:p.id,secret:`${code}-${p.id}`}));
  writeFileSync(path.join(dir,`${code}.json`),JSON.stringify({code,host:'s0',next:4,chat:[],chatSeq:0,game,seats,recoveryPids:[],shape:2,savedAt:Date.now()}));
 }
 vite=await createServer({server:{host:'127.0.0.1',port,strictPort:port!==0},logLevel:'error'});
 host=spawn(process.execPath,['--import','./register.mjs','host.mjs'],{cwd:new URL('../server/',import.meta.url),env:{...process.env,PORT:'0',ROOMS_DIR:dir,PROFILES_DIR:path.join(dir,'profiles'),RESULTS_DIR:`${dir}/results`,GRACE_MS:'600000',HOLD_MS:'600000',TURN_MS:'600000'},stdio:['ignore','pipe','pipe']});
 hostPort=await waitForHostPort(host);
 async function client(code,pid){
  const ws=new WebSocket(`ws://127.0.0.1:${hostPort}`),messages=[];sockets.push(ws);ws.on('message',d=>messages.push(JSON.parse(String(d))));await new Promise(r=>ws.on('open',r));
  ws.send(JSON.stringify(pid===null?{type:'hello',code,watch:true}:{type:'hello',code,secret:`${code}-${pid}`}));
  const next=async seq=>{for(let i=0;i<300;i++){const m=messages.find(m=>m.type==='state'&&m.game.seq>=seq);if(m)return structuredClone(m);const err=messages.find(m=>m.type==='error');if(err)throw Error(err.message);await wait(10);}throw Error('state timeout');};
  return{ws,next,state:await next(0)};
 }
 const ids=['p0','p1','p2','p3',null],peers=[],zeros=[];
 for(const id of ids){peers.push(await client('PSAA',id));zeros.push(await client('PSAB',id));}
 const stages={before:peers.map(p=>p.state),zero:zeros.map(p=>p.state)};
 for(const [i,view] of stages.before.entries())for(const p of view.game.players)assert.equal(p.hidden.vp,p.id===ids[i]?expected[Number(p.id.slice(1))].hidden:0);
 let actor=peers[0].state;
 for(const [label,vertexId] of [['live',g.vertices[2].id],['over',g.vertices[3].id]]){
  peers[0].ws.send(JSON.stringify({...actor.actionStamp,cid:crypto.randomUUID(),type:'place',kind:'stronghold',id:vertexId}));
  stages[label]=await Promise.all(peers.map(p=>p.next(actor.game.seq+1)));actor=stages[label][0];
 }
 assert.equal(stages.live[0].game.phase,'main');assert.equal(stages.over[0].game.phase,'over');
 for(const ws of sockets)ws.terminate();host.kill('SIGKILL');await new Promise(r=>host.once('exit',r));
 await vite.listen();browser=await chromium.launch({paintBoard: false, args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});mkdirSync('test-results',{recursive:true});
 const errors=[];let hint;
 const url=`http://127.0.0.1:${vite.httpServer.address().port}`;
 for(const [width,height,reduced,insets] of SIZES){
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<1000||!!insets,reducedMotion:reduced?'reduce':'no-preference'});
  const page=await context.newPage();if(insets)await(await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride',{insets});page.on('pageerror',e=>errors.push(e.message));await page.goto(url);
  await page.waitForFunction(()=>window.__emberisle);
  const load=async(view,i)=>page.evaluate(({view,i})=>{const store=window.__emberisle;store.setState({spectator:i===4,menuFor:null,chatOpen:false,code:'PSAA',seatId:`s${i}`});store.getState().loadState(view.game,view.you??'',i===0,'PSAA');},{view,i});
  for(let i=0;i<ids.length;i++){
   await load(stages.before[i],i);await page.locator('[data-menu-trigger="p0"]').waitFor();assert.equal(await page.getByTestId('hidden-point-hint').count(),0,'no reminder on the rail or strip');
   const beforeHole=await page.evaluate(()=>window.__isle?.insets());
   for(let p=0;p<4;p++){
    await page.locator(`[data-menu-trigger="p${p}"]`).click();
    const menu=page.getByTestId('player-menu');await menu.getByTestId('score-breakdown').waitFor();
    await whiteSurface(menu,`${width}x${height} player menu`);
    const text=await menu.getByTestId('hidden-point-hint').textContent();hint??=text;assert.equal(text,hint);
    const parts=await menu.locator('[data-component]').evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.dataset.component,Number(n.dataset.points)])));
    assert.deepEqual(parts,expected[p].parts);assert.equal(Object.values(parts).reduce((n,k)=>n+k,0),expected[p].public);
    if(i===p){assert.equal(await menu.getByTestId('private-points').textContent(),String(expected[p].hidden));assert.equal(await menu.getByTestId('private-total').textContent(),String(expected[p].public+expected[p].hidden));}
    else{assert.equal(await menu.getByTestId('private-points').count(),0);assert.equal(await menu.getByTestId('private-total').count(),0);assert.doesNotMatch(await menu.getByTestId('menu-facts').textContent(),/Your fortunes|points ×/);}
    if(i===4)assert.deepEqual(await menu.getByRole('button').evaluateAll(b=>b.map(x=>x.getAttribute('aria-label'))),width<1000?['Close']:[]);
    await page.keyboard.press('Escape');
   }
   // An already-open detail recomputes when the host broadcasts a score change.
   await page.locator('[data-menu-trigger="p0"]').click();
   await page.evaluate(view=>window.__emberisle.getState().loadState(view.game,view.you??'',false,'PSAA'),stages.live[i]);
   await page.waitForFunction(()=>document.querySelector('[data-component="outposts"]')?.dataset.points==='1');
   assert.equal(await page.locator('[data-component="strongholds"]').getAttribute('data-points'),'6');
   await page.keyboard.press('Escape');
   await load(stages.zero[i],i);await page.locator('[data-menu-trigger="p0"]').click();assert.equal(await page.getByTestId('player-menu').getByTestId('hidden-point-hint').textContent(),hint);await page.keyboard.press('Escape');
   await load(stages.over[i],i);await page.getByTestId('win-screen').waitFor();
   await whiteSurface(page.getByTestId('win-screen').locator(':scope > div'),`${width} scores`);
   assert.equal(await page.getByTestId('win-screen').evaluate(el=>getComputedStyle(el).backdropFilter),'none',`${width}: score backdrop has no blur`);
   for(let p=0;p<4;p++){assert.equal(await page.locator(`[data-player="p${p}"] [data-testid="win-hidden"]`).textContent(),String(expected[p].hidden));}
   await page.getByTestId('win-look').click();
   await whiteSurface(page.getByTestId('win-chip'),`${width} scores chip`);
   await page.locator('[data-menu-trigger="p1"]').click();assert.equal(await page.getByTestId('private-points').textContent(),'1');await page.keyboard.press('Escape');
  }
  await page.screenshot({path:`test-results/public-score-${width}x${height}.png`});await context.close();
  console.log(`ok ${width}x${height}${reduced?' reduced':''}${insets?' insets '+JSON.stringify(insets):''}: four seats + watcher; public components reconcile; live updates; own-only hidden points; identical zero/many reminder; full end reveal`);
 }
 assert.equal(hint,'Hidden fortunes may add points.');assert.deepEqual(errors,[]);console.log('public-score-prove: all passed');
}finally{
 for(const ws of sockets)ws.terminate();
 if(browser)await browser.close().catch(()=>{});
 if(vite)await vite.close().catch(()=>{});
 if(host&&host.exitCode===null&&host.signalCode===null){
  const exited=new Promise(resolve=>host.once('exit',resolve));
  host.kill();
  await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,2000))]);
  if(host.exitCode===null&&host.signalCode===null)host.kill('SIGKILL');
 }
 if(dir)rmSync(dir,{recursive:true,force:true, maxRetries: 5, retryDelay: 100 });
}
