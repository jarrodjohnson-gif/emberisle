// #2048: online, one Bank tap for two kinds (6 grain for 1 wool plus 1 ore at a 3:1 dock) lands both kinds through
// server/host.mjs, sending the second kind on the state the first produced. One kind is still one send.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from './proof-browser.mjs';
import { createServer } from 'vite';
import { createGame } from '../src/lib/game/board.ts';

const directory=mkdtempSync(path.join(tmpdir(),'emberisle-bank-online-')),code='BANK';
const shots=process.env.TRADE_BANK_ONLINE_SHOTS;
const game=createGame({humans:[{name:'Jarrod'},{name:'Joshua'},{name:'Dune'}],bots:0,seed:14,wayfarerMode:'off'});
game.phase='main';game.rollOff=null;game.current='p0';game.log=[];
for(const vertex of game.vertices){vertex.building=null;vertex.harbor=null;}
const dock=game.vertices[0];dock.harbor='any';dock.building={playerId:'p0',kind:'outpost'};
for(const player of game.players)for(const resource of ['timber','clay','wool','grain','ore'])player.resources[resource]=0;
game.players[0].resources.grain=21;
game.bank={timber:19,clay:19,wool:19,grain:10,ore:19};
const seats=game.players.map((p,i)=>({id:`s${i}`,name:p.name,color:p.color,ready:true,pid:p.id,secret:`fixture-${p.id}`}));
writeFileSync(path.join(directory,`${code}.json`),JSON.stringify({code,host:'s0',next:3,chat:[],chatSeq:0,game,seats,shape:2,savedAt:Date.now(),wayfarerMode:'off'}));
const host=spawn(process.execPath,['--import','./register.mjs','host.mjs'],{cwd:new URL('../server/',import.meta.url),env:{...process.env,PORT:'0',ROOMS_DIR:directory,PROFILES_DIR:path.join(directory,'profiles'),RESULTS_DIR:path.join(directory,'results'),TURN_MS:'600000',GRACE_MS:'600000',HOLD_MS:'600000'},stdio:['ignore','pipe','pipe']});
let stderr='';host.stderr.on('data',data=>stderr+=data);
process.on('exit',()=>{host.kill();rmSync(directory,{recursive:true,force:true});});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>process.exit(130));
let browser,vite;
try{
 const hostPort=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error(`host startup timeout: ${stderr}`)),10000);host.once('error',reject);host.once('exit',c=>{clearTimeout(timeout);reject(Error(`host exit ${c}: ${stderr}`));});host.stdout.on('data',data=>{const m=String(data).match(/listening (\d+)/);if(m){clearTimeout(timeout);resolve(Number(m[1]));}});});
 const port=Number(process.env.VITE_PORT)||18751;
 vite=await createServer({server:{host:'127.0.0.1',port,strictPort:true},logLevel:'error'});await vite.listen();
 browser=await chromium.launch();
 const errors=[];
 async function tab(pid,phone){
  const context=await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:720},hasTouch:phone,isMobile:phone,deviceScaleFactor:2});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.addInitScript(({pid,code})=>{
   localStorage.setItem('emberisle-seat',JSON.stringify({code,secret:`fixture-${pid}`}));localStorage.setItem('emberisle-seat-live',code);localStorage.setItem('emberisle-chat-open','0');
   for(const method of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced'])WebGL2RenderingContext.prototype[method]=()=>{};
   // Every bank intent this page puts on the wire, and every error the host sends back.
   // __holdBank keeps bank intents off the wire until released; __dropAfterBank drops every state push after the next one.
   // __deliver hands the page a state push of the test's own, built from the last real one (__lastState).
   window.__bankSent=[];window.__hostErrors=[];window.__held=[];window.__sockets=[];
   const send=WebSocket.prototype.send;
   WebSocket.prototype.send=function(data){
    const msg=JSON.parse(data);
    if(msg.type!=='tradeBank')return send.call(this,data);
    window.__bankSent.push({take:msg.take,count:msg.count,baseSeq:msg.baseSeq});
    if(window.__dropAfterBank)window.__dropState=true;
    if(window.__holdBank)return void window.__held.push(()=>send.call(this,data));
    return send.call(this,data);
   };
   const descriptor=Object.getOwnPropertyDescriptor(WebSocket.prototype,'onmessage');
   Object.defineProperty(WebSocket.prototype,'onmessage',{...descriptor,set(callback){
    if(!window.__sockets.includes(this))window.__sockets.push(this);
    descriptor.set.call(this,event=>{
     const msg=JSON.parse(event.data);
     if(msg.type==='error')window.__hostErrors.push(msg.message);
     if(msg.type==='state'){if(window.__dropState)return;window.__lastState=msg;window.__deliver=m=>callback.call(this,{data:JSON.stringify(m)});}
     callback.call(this,event);
    });
   }});
  },{pid,code});
  await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${hostPort}`);
  await page.waitForFunction(pid=>window.__emberisle?.getState().state&&window.__emberisle.getState().localId===pid,pid);
  return page;
 }
 const a=await tab('p0',true),b=await tab('p1',false),c=await tab('p2',false);
 const read=page=>page.evaluate(()=>{const s=window.__emberisle.getState();return{hand:{...s.state.players[0].resources},bank:{...s.state.bank},seq:s.state.seq,sent:window.__bankSent.slice(),hostErrors:window.__hostErrors.slice(),error:s.error,toast:s.toast,open:s.tradeOpen};});
 const panel=a.getByTestId('trade-panel');
 const tap=async(give,want)=>{
  await a.evaluate(()=>window.__emberisle.getState().setTradeOpen(true));await panel.waitFor();
  for(const [label,n] of Object.entries(give))for(let i=0;i<n;i++)await panel.getByRole('button',{name:`More ${label} to give`,exact:true}).click();
  for(const [label,n] of Object.entries(want))for(let i=0;i<n;i++)await panel.getByRole('button',{name:`More ${label} to want`,exact:true}).click();
 };
 // Waits up to 10 s for a state; a timeout fails the proof with what never came and what the page holds instead.
 const until=async(page,what,predicate,arg)=>{try{await page.waitForFunction(predicate,arg,{timeout:10000});}catch(cause){throw Error(`${what} never came: ${JSON.stringify(await read(page))}`,{cause});}};
 // A push applies the hand, bank and seq, and sends any second kind, in one task: at this seq they have all happened.
 const settle=(page,seq)=>until(page,`state seq ${seq}`,seq=>window.__emberisle.getState().state.seq>=seq,seq);
 const shot=async(name)=>{if(!shots)return;mkdirSync(shots,{recursive:true});await a.screenshot({path:path.join(shots,`${name}.png`)});};

 // Two kinds, one tap.
 const start=await read(a);
 await tap({Wheat:6},{Sheep:1,Stone:1});
 assert.equal((await a.locator('.trade-bank').textContent()).trim(),'Dock 3:1','a 3:1 dock offers the two-kind pile');
 await shot('before-tap');
 await a.locator('.trade-bank').click();
 await panel.waitFor({state:'detached'});
 await settle(a,start.seq+2);
 await a.waitForTimeout(600); // Negative wait: no toast, error or extra send may follow.
 await shot('after-tap');
 const two=await read(a);
 console.log(`two kinds: sent ${JSON.stringify(two.sent)}, host errors ${JSON.stringify(two.hostErrors)}, hand ${JSON.stringify(two.hand)}`);
 assert.deepEqual(two.hostErrors,[],'the host refuses neither kind');
 assert.equal(two.error,null,'no error shows');assert.equal(two.toast,start.toast,'no new toast shows');
 assert.deepEqual(two.sent.map(s=>s.take),['wool','ore'],'one send per kind');
 assert.equal(two.sent[1].baseSeq,two.sent[0].baseSeq+1,'the second kind is sent on the state the first produced');
 assert.deepEqual(two.hand,{...start.hand,grain:start.hand.grain-6,wool:start.hand.wool+1,ore:start.hand.ore+1},'grain is down 6, wool and ore up 1 each');
 assert.deepEqual(two.bank,{...start.bank,grain:start.bank.grain+6,wool:start.bank.wool-1,ore:start.bank.ore-1},'the bank moved the same way');
 assert.equal(two.seq,start.seq+2,'two actions settle');
 for(const [name,page] of [['guest p1',b],['guest p2',c]]){
  await page.waitForFunction(seq=>window.__emberisle.getState().state.seq>=seq,two.seq);
  const seen=await read(page);
  assert.deepEqual(seen.bank,two.bank,`${name} sees the same bank`);
 }
 console.log('ok online two-kind bank tap: both kinds land, no error, guests see the same bank');

 // One kind, one tap, one send.
 await tap({Wheat:3},{Sheep:1});
 assert.equal((await a.locator('.trade-bank').textContent()).trim(),'Dock 3:1','a 3:1 dock offers the one-kind pile');
 await a.locator('.trade-bank').click();
 await panel.waitFor({state:'detached'});
 await settle(a,two.seq+1);
 await a.waitForTimeout(600); // Negative wait: the window in which a wrong second send would go out.
 const one=await read(a);
 assert.deepEqual(one.sent.slice(two.sent.length).map(s=>s.take),['wool'],'one kind is one send');
 assert.deepEqual(one.hostErrors,[],'the host refuses nothing');assert.equal(one.error,null,'no error shows');
 assert.deepEqual(one.hand,{...two.hand,grain:two.hand.grain-3,wool:two.hand.wool+1},'3 grain for 1 wool lands');
 assert.equal(one.seq,two.seq+1,'one action settles');
 console.log('ok online one-kind bank tap: one send, one action');

 // Only the push that carries the first kind sends the second. Here the first kind is held off the wire while a push of
 // the page's own (seq + 1, the hand unchanged) arrives: it must send nothing, and both kinds still land once it goes.
 await a.evaluate(()=>window.__holdBank=true);
 await tap({Wheat:6},{Sheep:1,Stone:1});
 await a.locator('.trade-bank').click();
 await panel.waitFor({state:'detached'});
 await a.waitForFunction(n=>window.__bankSent.length===n,one.sent.length+1);
 await a.evaluate(()=>{const m=structuredClone(window.__lastState);m.game.seq++;m.actionStamp.baseSeq++;window.__deliver(m);});
 await a.waitForTimeout(600); // Negative wait: the push must send nothing.
 assert.deepEqual((await read(a)).sent.slice(one.sent.length).map(s=>s.take),['wool'],'a push that does not carry the first kind sends nothing');
 await a.evaluate(()=>{window.__holdBank=false;window.__held.splice(0).forEach(go=>go());});
 await until(a,'the second kind on the wire',n=>window.__bankSent.length>=n,one.sent.length+2);
 await settle(a,one.seq+2);
 const race=await read(a);
 console.log(`unrelated push first: sent ${JSON.stringify(race.sent.slice(one.sent.length))}, host errors ${JSON.stringify(race.hostErrors)}`);
 assert.deepEqual(race.hostErrors,[],'the host refuses neither kind after an unrelated push');
 assert.deepEqual(race.sent.slice(one.sent.length).map(s=>s.take),['wool','ore'],'the second kind follows the push that carries the first');
 assert.deepEqual(race.hand,{...one.hand,grain:one.hand.grain-6,wool:one.hand.wool+1,ore:one.hand.ore+1},'both kinds land after an unrelated push');
 console.log('ok online two-kind bank tap: an unrelated push sends nothing; the push with the first kind sends the second');

 // A new socket drops what the tap still owes: the first kind's push is lost, the page redials, and the rejoin's state
 // (which carries the first kind) sends nothing more.
 await a.evaluate(()=>window.__dropAfterBank=true);
 await tap({Wheat:6},{Sheep:1,Stone:1});
 await a.locator('.trade-bank').click();
 await panel.waitFor({state:'detached'});
 await a.waitForFunction(n=>window.__bankSent.length===n,race.sent.length+1);
 await b.waitForFunction(seq=>window.__emberisle.getState().state.seq>=seq,race.seq+1);
 await a.evaluate(()=>{window.__dropAfterBank=false;window.__dropState=false;window.__sockets.at(-1).close();});
 await a.waitForFunction(seq=>window.__emberisle.getState().state.seq>=seq,race.seq+1,{timeout:15000});
 await a.waitForTimeout(800); // Negative wait: the rejoin must send nothing more.
 const rejoin=await read(a);
 console.log(`rejoin before the first kind's push: sent ${JSON.stringify(rejoin.sent.slice(race.sent.length))}, host errors ${JSON.stringify(rejoin.hostErrors)}, hand ${JSON.stringify(rejoin.hand)}`);
 assert.deepEqual(rejoin.sent.slice(race.sent.length).map(s=>s.take),['wool'],'a rejoin drops the kinds the tap still owed');
 assert.deepEqual(rejoin.hostErrors,[],'the host refuses nothing across the rejoin');
 assert.deepEqual(rejoin.hand,{...race.hand,grain:race.hand.grain-3,wool:race.hand.wool+1},'only the first kind landed');
 assert.equal(rejoin.seq,race.seq+1,'one action settled');
 console.log('ok online two-kind bank tap: a rejoin drops the rest of the tap');
 assert.deepEqual(errors.filter(e=>!/WebGL|GPU|favicon/i.test(e)),[],'no page errors');
}finally{
 await browser?.close();await vite?.close();
 // The host may still be saving the room: let it exit before the exit handler removes its directory.
 if(host.exitCode===null){host.kill();await once(host,'exit');}
}
process.exit(0);
