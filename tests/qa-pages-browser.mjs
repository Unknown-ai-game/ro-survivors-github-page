import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createReadStream, existsSync } from "node:fs";
import { readFile, readdir, mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { stagePages, buildQaPages, QA_REPOSITORY } from "../scripts/stage-pages.mjs";

const repo=fileURLToPath(new URL("../",import.meta.url));
const gameRoot=path.join(repo,"ro-survivors-frontend-2026-12-02");
const temp=await mkdtemp(path.join(tmpdir(),"ro-qa-pages-")),output=path.join(temp,"site");
const bundleRelative="build/main-B5fPZH1M.js";
const original=await readFile(path.join(gameRoot,bundleRelative),"utf8");
const digest=body=>createHash("sha256").update(body).digest("hex");
const hook=`
window.__qaPagesVerify={
 app:Es,world:()=>W,
 ready(){Es.ticker.stop();Gt.hide();},
 make(id){const job='swordsman',c={...OI(job),id,name:'QA boundary',slot:0,job,look:{gender:'m',hair:1,hairColor:0,cloth:0},record:II(),createdAt:Date.now(),level:60,jobLevel:50};io(c);return st(id);},
 character:st,
 async start(id){await Zi(st(id),undefined,{...An,bank:1,pace:3},'prontera');await W.world3d.whenReady();},
 frame(){const w=W,advance=w.advance;let elapsed;w.advance=value=>{elapsed=value;};try{Es.ticker.update(Es.ticker.lastTime+50);}finally{w.advance=advance;}return elapsed;}
};`;
const mime={".js":"text/javascript",".mjs":"text/javascript",".html":"text/html",".css":"text/css",".json":"application/json",".png":"image/png",".jpg":"image/jpeg",".webp":"image/webp",".svg":"image/svg+xml",".wasm":"application/wasm",".ogg":"audio/ogg",".mp3":"audio/mpeg"};
let browser,server,external;
try{
  await stagePages({output,repository:QA_REPOSITORY,branch:"dev",qa:true});
  assert.equal(await readFile(path.join(output,"index.html"),"utf8"),await readFile(path.join(gameRoot,"index.html"),"utf8"));
  assert.equal(digest(await readFile(path.join(output,bundleRelative))),digest(original));
  const produced=await readdir(path.join(output,"qa"));
  const productionGame=await readFile(path.join(output,"qa",produced.find(name=>name.startsWith("game-"))),"utf8");
  assert.match(productionGame,/__RO_QA__/);
  assert.doesNotMatch(productionGame,/__qaPagesVerify/);
  // Append inspection seams in this disposable test artifact only. The same
  // builder and all production initialization/worker/storage paths still run.
  await buildQaPages({gameRoot,output:path.join(output,"qa"),repository:QA_REPOSITORY,testHook:hook});
  const prefix="/ro-survivors-github-page/";
  server=createServer(async(req,res)=>{
    try{
      let pathname=decodeURIComponent(new URL(req.url,"http://local").pathname);
      if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
      const file=path.resolve(output,pathname.slice(prefix.length));
      if(file!==output&&!file.startsWith(output+path.sep)){res.writeHead(403).end();return;}
      const info=await stat(file);
      if(info.isDirectory()){
        if(!pathname.endsWith("/")){res.writeHead(301,{Location:pathname+"/"}).end();return;}
        pathname+="index.html";
      }
      const target=path.resolve(output,pathname.slice(prefix.length));
      const metadata=await stat(target);
      res.writeHead(200,{"Content-Type":mime[path.extname(target)]??"application/octet-stream","Content-Length":metadata.size,"Cache-Control":"no-store"});
      if(req.method==="HEAD")res.end();else createReadStream(target).pipe(res);
    }catch{res.writeHead(404).end();}
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url=`http://127.0.0.1:${server.address().port}${prefix}`;
  const chrome=process.env.CHROME_PATH??"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser=await chromium.launch({...(existsSync(chrome)?{executablePath:chrome}:{}),headless:true,args:["--enable-unsafe-swiftshader"]});
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  // No live backend calls are needed to test either entry.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1(?::|\/))/,route=>route.abort("blockedbyclient"));
  const normal=await context.newPage();
  await normal.route(new URL(bundleRelative,url).href,route=>route.fulfill({contentType:"text/javascript",body:original+hook}));
  await normal.goto(url,{waitUntil:"domcontentloaded"});
  await normal.waitForFunction(()=>window.__qaPagesVerify&&!document.querySelector("#sp-play").disabled,undefined,{timeout:120000});
  const normalSaves=await normal.evaluate(()=>{
    const t=window.__qaPagesVerify;t.ready();t.make("normal-qa-boundary-character");
    localStorage.setItem("qa-boundary-marker","normal");
    sessionStorage.setItem("qa-boundary-session","normal");
    return Object.fromEntries(Object.entries(localStorage).filter(([,value])=>value.includes("normal-qa-boundary-character")));
  });
  assert.ok(Object.keys(normalSaves).length);
  await normal.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js"),undefined,{timeout:60000});
  await normal.evaluate(async()=>{const cache=await caches.open("ro-normal-qa-preserve");await cache.put("qa-boundary-sentinel",new Response("normal cache"));});

  const qa=await context.newPage(),errors=[];
  qa.on("pageerror",error=>errors.push(error.message));
  qa.on("console",message=>{if(message.type()==="error")console.error("QA console:",message.text().slice(0,900));});
  await qa.goto(new URL("qa/",url).href,{waitUntil:"domcontentloaded"});
  try{
    await qa.waitForFunction(()=>window.__RO_QA__?.attached&&window.__qaPagesVerify?.app?.ticker&&!document.querySelector("#sp-play").disabled,undefined,{timeout:120000});
  }catch(error){console.error("QA boot:",await qa.locator("body").innerText(),errors);throw error;}
  assert.equal(await qa.locator("#qa-lock-hp").isChecked(),false);
  assert.equal(await qa.locator("#qa-speed").isChecked(),false);
  await mkdir(path.join(repo,"test-results"),{recursive:true});
  await qa.screenshot({path:path.join(repo,"test-results/qa-pages-entry-desktop.png")});
  await qa.setViewportSize({width:390,height:844});await qa.waitForTimeout(400);
  await qa.screenshot({path:path.join(repo,"test-results/qa-pages-entry-mobile.png")});
  await qa.setViewportSize({width:1280,height:900});
  assert.equal(await qa.evaluate(()=>navigator.serviceWorker.controller?.scriptURL.endsWith("/qa/network-only-sw.js")),true);
  assert.equal(await normal.evaluate(()=>navigator.serviceWorker.controller?.scriptURL.endsWith("/qa/network-only-sw.js")),false);
  assert.equal(await qa.evaluate(()=>localStorage.getItem("qa-boundary-marker")),null);
  assert.equal(await qa.evaluate(()=>sessionStorage.getItem("qa-boundary-session")),null);
  assert.equal(await qa.evaluate(()=>window.__qaPagesVerify.character("normal-qa-boundary-character")),undefined);
  await qa.evaluate(async()=>{
    const t=window.__qaPagesVerify;t.ready();t.make("pages-qa-character");
    localStorage.setItem("qa-boundary-marker","qa");
    sessionStorage.setItem("qa-boundary-session","qa");
    await t.start("pages-qa-character");
  });
  await qa.locator("#qa-lock-hp").check();await qa.locator("#qa-speed").check();
  const locked=await qa.evaluate(()=>{const t=window.__qaPagesVerify,w=t.world(),before=w.hp;w.hurtPlayer(10,undefined,true);return {lost:before-w.hp,elapsed:t.frame()};});
  assert.equal(locked.lost,0);assert.ok(Math.abs(locked.elapsed-.25)<1e-8);
  await qa.locator("#qa-lock-hp").uncheck();await qa.locator("#qa-speed").uncheck();
  const native=await qa.evaluate(()=>{const t=window.__qaPagesVerify,w=t.world(),before=w.hp;w.hurtPlayer(10,undefined,true);return {lost:before-w.hp,elapsed:t.frame()};});
  assert.equal(native.lost,10);assert.ok(Math.abs(native.elapsed-.15)<1e-8);
  assert.equal(await normal.evaluate(()=>localStorage.getItem("qa-boundary-marker")),"normal");
  assert.equal(await normal.evaluate(()=>sessionStorage.getItem("qa-boundary-session")),"normal");
  assert.deepEqual(await normal.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),Object.keys(normalSaves)),normalSaves);
  assert.equal(await normal.evaluate(async()=>await (await (await caches.open("ro-normal-qa-preserve")).match("qa-boundary-sentinel")).text()),"normal cache");
  assert.equal(await normal.evaluate(()=>typeof window.__RO_QA__),"undefined");

  // CSP blocks an actual second origin, without probing the real backend.
  let hits=0;
  external=createServer((_req,res)=>{hits++;res.end("external");});external.listen(0,"127.0.0.1");await once(external,"listening");
  const externalUrl=`http://127.0.0.1:${external.address().port}/`;
  assert.equal(await qa.evaluate(async target=>{try{await fetch(target);return "allowed";}catch{return "blocked";}},externalUrl),"blocked");
  assert.equal(hits,0);

  // Let the real render loop upload textures before visual verification. The
  // deterministic timing assertions above intentionally stopped that loop.
  await qa.locator("#qa-lock-hp").check();
  await qa.locator("#qa-speed").check();
  await qa.evaluate(()=>window.__qaPagesVerify.app.ticker.start());
  await qa.setViewportSize({width:390,height:844});
  await qa.waitForTimeout(600);
  assert.equal(await qa.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await qa.evaluate(()=>{
    const host=document.querySelector("#ro-qa-panel"),panel=host.getBoundingClientRect();
    return ["skillbar","runitems"].every(id=>{
      const control=document.getElementById(id),rect=control.getBoundingClientRect();
      const clear=panel.bottom<=rect.top||panel.top>=rect.bottom||panel.right<=rect.left||panel.left>=rect.right;
      const target=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return clear&&target!==host;
    });
  }),true,"expanded mobile QA panel must not cover or intercept game controls");
  await qa.locator("#ro-qa-panel summary").click();
  assert.equal(await qa.locator("#qa-lock-hp").isVisible(),false);
  await qa.locator("#ro-qa-panel summary").click();
  assert.equal(await qa.locator("#qa-lock-hp").isVisible(),true);
  await mkdir(path.join(repo,"test-results"),{recursive:true});
  await qa.screenshot({path:path.join(repo,"test-results/qa-pages-mobile.png")});
  await qa.setViewportSize({width:1280,height:900});
  await qa.waitForTimeout(600);
  await qa.screenshot({path:path.join(repo,"test-results/qa-pages-desktop.png")});
  await qa.reload({waitUntil:"domcontentloaded"});
  await qa.waitForFunction(()=>window.__RO_QA__?.attached&&window.__qaPagesVerify,undefined,{timeout:120000});
  assert.equal(await qa.evaluate(()=>localStorage.getItem("qa-boundary-marker")),"qa");
  assert.ok(await qa.evaluate(()=>window.__qaPagesVerify.character("pages-qa-character")));
  assert.equal(await qa.locator("#qa-speed").isChecked(),false);
  qa.once("dialog",dialog=>dialog.accept());
  await qa.locator("#qa-reset").click();
  await qa.waitForFunction(()=>window.__RO_QA__?.attached&&window.__qaPagesVerify&&localStorage.getItem("qa-boundary-marker")===null,undefined,{timeout:120000});
  assert.equal(await qa.evaluate(()=>window.__qaPagesVerify.character("pages-qa-character")),undefined);
  assert.equal(await normal.evaluate(()=>localStorage.getItem("qa-boundary-marker")),"normal");
  assert.deepEqual(await normal.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),Object.keys(normalSaves)),normalSaves);
  assert.equal(await qa.locator("#qa-normal").getAttribute("href"),url);
  await qa.locator("#qa-normal").click();
  await qa.waitForURL(url);
  assert.equal(await qa.evaluate(()=>typeof window.__RO_QA__),"undefined");
  assert.equal(digest(await readFile(path.join(gameRoot,bundleRelative))),digest(original));
  assert.deepEqual(errors,[]);
  console.log("Pages QA passed: production staging, real HP/speed toggles, separate persistent saves and reset, preserved normal worker/cache/character, scoped QA worker, blocked external connections, mobile/desktop, unchanged normal source.");
}finally{
  await browser?.close();
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  if(external){external.closeAllConnections();await new Promise(resolve=>external.close(resolve));}
  await rm(temp,{recursive:true,force:true});
}
