import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import {answerLiveEvents} from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, PHONE_HEIGHTS, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';
const output=evidenceDir();
const report={fixtureOnly:true,checks:[],pageErrors:[],mutations:[],blockedExternal:[]};
await assertFixtureServer(base);
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext();
 await context.addInitScript(()=>{localStorage.setItem('sunaar.token','synthetic-header');localStorage.setItem('sunaar.user',JSON.stringify({id:999999,account_type:'admin',role:'super_admin',full_name:'Synthetic Administrator',email:'header@example.invalid'}));});
 await context.route('**/*',route=>{
  const req=route.request();const url=new URL(req.url());
  if(!url.pathname.startsWith('/api/')){if(url.origin===new URL(base).origin)return route.continue();report.blockedExternal.push(url.origin);return route.abort();}
  /* Only the shell's stream-ticket POST is allowed; every other write is still recorded. */
  const live=answerLiveEvents(route);if(live)return live;
  if(req.method()!=='GET'){report.mutations.push(url.pathname);return route.abort();}
  if(url.pathname==='/api/auth/me')return route.fulfill({json:{user:{id:999999,account_type:'admin',role:'super_admin',full_name:'Synthetic Administrator',email:'header@example.invalid'}}});
  if(url.pathname==='/api/org/users')return route.fulfill({json:{data:[],pagination:{page:1,pages:0,total:0,perPage:15}}});
  if(url.pathname==='/api/org/branches/lookup')return route.fulfill({json:{branches:[{id:7,code:'FIXTURE',name:'Synthetic showroom'}]}});
  return route.fulfill({status:503,json:{message:'Synthetic unrelated endpoint unavailable'}});
 });
 const page=await context.newPage();const cdp=await context.newCDPSession(page);page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(60000);page.on('pageerror',error=>report.pageErrors.push(error.message));
 const inspect=async(drawer,label,width)=>{
  await drawer.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
  /* Batch 18: the anvatrix Drawer head is .ax-drawer-head with an h2 title; the close control keeps .drawer-x. */
  const geometry=await drawer.locator('.ax-drawer-head').evaluate(header=>{
   const text=header.firstElementChild;const close=header.querySelector('.drawer-x');
   const rect=element=>{const {x,y,width,height,right,bottom}=element.getBoundingClientRect();return{x,y,width,height,right,bottom};};
   const lines=[...text.querySelectorAll('h2,p')].flatMap(element=>{const range=document.createRange();range.selectNodeContents(element);return[...range.getClientRects()].map(({x,y,width,height,right,bottom})=>({x,y,width,height,right,bottom}));});
   return{header:rect(header),text:rect(text),close:rect(close),lines,font:getComputedStyle(text.querySelector('h2')).fontFamily};
  });
  assert.ok(geometry.header.x>=-1&&geometry.header.right<=width+1,label+' '+width+' header within viewport');
  assert.ok(geometry.text.right<=geometry.close.x-1,`${label} ${width} reserved close column`);
  assert.ok(geometry.close.width>=44&&geometry.close.height>=44,`${label} ${width} close target`);
  assert.ok(geometry.lines.every(line=>line.x>=geometry.text.x-1&&line.right<=geometry.text.right+1&&line.bottom<=geometry.header.bottom+1),`${label} ${width} all text remains in header column`);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  report.checks.push({width,label,geometry,overlap:'none'});
 };
 for(const width of[360,390,430,768,1024,1280,1440,1920]){
  console.log(`Drawer headers ${width}`);/* The 44px close target is a touch-screen rule (phones and tablets): anvatrix icon buttons grow to 44px under (pointer: coarse), so every width runs as a touch screen. */await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});await page.setViewportSize({width,height:900});await page.goto(`${base}/org/users`);
  const add=page.getByRole('button',{name:'Add user',exact:true}).filter({visible:true});await add.click();const user=page.getByRole('dialog',{name:'Add user',exact:true});await user.getByRole('textbox',{name:'Name',exact:true}).waitFor();await inspect(user,'Users long subtitle',width);
  if([360,1440].includes(width))await page.screenshot({path:path.join(output,`users-header-${width}.png`),animations:'disabled',timeout:45000});
  await user.getByRole('button',{name:'Close',exact:true}).click();await user.waitFor({state:'hidden'});await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='Add user');
  await page.goto(`${base}/test/fixtures/org-dialog.html`);await page.getByRole('button',{name:'Open shared drawer',exact:true}).click();const shared=page.getByRole('dialog',{name:'Shared fixture drawer',exact:true});await shared.getByRole('textbox',{name:'Fixture reference',exact:true}).waitFor();await inspect(shared,'Canonical fixture long subtitle',width);
  await shared.getByRole('button',{name:'Review fixture action',exact:true}).click();const confirmation=page.getByRole('alertdialog',{name:'Shared fixture confirmation',exact:true});await confirmation.waitFor();await page.keyboard.press('Tab');assert.equal(await confirmation.evaluate(element=>element.contains(document.activeElement)),true);await page.keyboard.press('Escape');await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='Review fixture action');await page.keyboard.press('Escape');await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='Open shared drawer');
 }
 /* Phone layout (owner 24-Sep-2026): the Add user drawer (long subtitle) on a touch phone at 360 / 390 / 430. */
 report.phoneLayout=[];const phoneFailures=[];
 for(const width of PHONE_WIDTHS){
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});await page.setViewportSize({width,height:PHONE_HEIGHTS[width]});await page.goto(`${base}/org/users`);
  await page.getByRole('button',{name:'Add user',exact:true}).filter({visible:true}).click();await page.getByRole('dialog',{name:'Add user',exact:true}).getByRole('textbox',{name:'Name',exact:true}).waitFor();
  try{await assertPhoneLayout(page,`add user drawer ${width}`,{checks:['overflow','edges','rows','touch'],results:report.phoneLayout});}catch(error){phoneFailures.push(error.message);}
 }
 assert.deepEqual(phoneFailures,[],`Phone layout:\n${phoneFailures.join('\n')}`);report.checks.push({phoneLayoutProbe:'pass',widths:[...PHONE_WIDTHS]});
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.mutations,[]);
}catch(error){report.failure=error.message;throw error;}finally{await browser.close();await fs.writeFile(path.join(output,'drawer-header-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({checks:report.checks.length,pageErrors:report.pageErrors,mutations:report.mutations}));
