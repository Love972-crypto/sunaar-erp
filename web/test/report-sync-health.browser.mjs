import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir,clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url),{chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=process.env.SUNAAR_QA_BASE,output=evidenceDir();
clearStaleFailure(output,'report-sync-health-failure.png');
await assertFixtureServer(base);
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
const from=new Date(Date.parse(today)-29*86400000).toISOString().slice(0,10),stamp=new Date().toISOString();
const daily=(state='observed')=>({state,eligibleDays:30,observedDays:state==='certified_empty'?0:29,verifiedDays:state==='certified_empty'?30:0,
    noDataDays:state==='certified_empty'?0:1,missingDates:state==='certified_empty'?[]:[today],lastStoredAt:stamp,verifiedAsOf:state==='certified_empty'?stamp:null});
const rows=Array.from({length:500},(_,i)=>({id:i+1,code:`BR${String(i+1).padStart(3,'0')}`,activeSince:i===499?null:'2026-01-01',sells:i!==498,
    state:i===499?'not_trading':i===498?'not_applicable':'trading',
    sales:{daily:daily(i===1?'certified_empty':'observed'),currentDay:{state:i===1?'certified_empty':'no_data'},queue:[]},
    kitty:{daily:daily(),currentDay:{state:'observed'},monthly:[],periods:[],queue:[]}}));
rows[499].sales.daily={state:'not_trading',eligibleDays:0,observedDays:0,verifiedDays:0,noDataDays:0,missingDates:[]};
rows[499].kitty.daily={...rows[499].sales.daily};rows[499].sales.currentDay={state:'not_trading'};rows[499].kitty.currentDay={state:'not_trading'};
rows[2].sales.daily=daily('certified_empty');rows[2].kitty.daily=daily('certified_empty');
const recentFrom=new Date(Date.parse(today)-2*86400000).toISOString().slice(0,10);
const yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
const attemptFreshness={state:'ready',from:recentFrom,to:today,targetSeconds:600,checkedAt:stamp,
    branches:rows.filter(row=>row.state==='trading').flatMap(row=>['sales','kitty'].map(pipeline=>({branchId:row.id,pipeline,
        state:row.id===3?'overdue':'within_target',expectedDays:3,overdueDays:row.id===3?(pipeline==='sales'?1:2):0,
        overdueDates:row.id===3?(pipeline==='sales'?[yesterday]:[recentFrom,yesterday]):[],lastAttemptAt:stamp})))};
const report={generatedAt:stamp,range:{from,to:today,today},branches:rows,roster:{activeBranches:500},summary:{sales:{verifiedBranchDays:30},kitty:{verifiedBranchDays:0}},
    attemptFreshness,
    sourceAdapter:{observedRecoveryEnabled:true,verifiedPublicationEnabled:false},alerts:{configured:true,enabled:true,schedulerEnabled:true,deliveryStatus:{pending:1,failed:0,lastDeliveredAt:stamp}},
    control:{configured:true,rows:[{pipeline:'sales',mode:'observed',status:'pending',jobs:1000}],branchIssueCounts:[{branch_id:1,count:1}],queueIssueCount:1,queueIssues:[{branch_id:1,pipeline:'sales',error_code:'SALES_OBSERVED_OWNER_REVIEW_REQUIRED',next_attempt_at:stamp}],discoveryIssues:[]}};
const evidence={fixtureOnly:true,checks:[],stateChecks:[],pageErrors:[],mutations:[],sessionBootstrapRequests:0,externalRequests:[],requests:[]};
let mode='loaded',release=null,actorRole='admin',monitorMode='ready';
const browser=await chromium.launch({channel:'chrome',headless:true});const deadline=setTimeout(()=>browser.close().catch(()=>{}),240000);
let page;
try{
    const context=await browser.newContext({reducedMotion:'reduce'});
    await context.addInitScript(()=>{localStorage.setItem('sunaar.token','synthetic-report-health');if(!localStorage.getItem('sunaar.user'))localStorage.setItem('sunaar.user',JSON.stringify({id:999999,account_type:'admin',role:'admin',full_name:'Fixture Admin'}));});
    await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.origin!==new URL(base).origin){evidence.externalRequests.push(url.origin);return route.abort();}
        if(!url.pathname.startsWith('/api/'))return route.continue();
        // Existing shell obtains a short-lived SSE ticket on every login/load.
        // It is session bootstrap, not a report recovery or financial mutation.
        if(url.pathname==='/api/events/ticket'&&request.method()==='POST'){evidence.sessionBootstrapRequests+=1;return route.fulfill({json:{ok:true}});}
        if(request.method()!=='GET'){evidence.mutations.push({path:url.pathname,method:request.method()});return route.fulfill({json:{ok:true}});}
        if(url.pathname==='/api/auth/me')return route.fulfill({json:{user:{id:999999,account_type:'admin',role:actorRole,full_name:'Fixture Admin'}}});
        if(url.pathname==='/api/sales/sync-health'){
            evidence.requests.push(Object.fromEntries(url.searchParams));
            if(mode==='loading')await new Promise(resolve=>{release=resolve;});
            if(mode==='error')return route.fulfill({status:503,json:{message:'Synthetic health unavailable'}});
            return route.fulfill({json:{...report,branches:mode==='empty'?[]:rows,attemptFreshness:monitorMode==='ready'?attemptFreshness:monitorMode==='missing'?undefined:{state:monitorMode,branches:[]}}});
        }
        return route.fulfill({json:{data:[],rows:[],branches:[],count:0,unread:0}});
    });
    page=await context.newPage();page.on('pageerror',error=>evidence.pageErrors.push(error.message));
    const list=()=>page.locator('[aria-label="Branch sync coverage"]');
    const overflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no page horizontal overflow');
    await page.goto(`${base}/sales/sync-health`);await list().getByText('BR001',{exact:true}).waitFor();
    for(const theme of ['light','dark','ai'])for(const width of [360,905,1240,390,430,768,1024,1280,1440]){
        await page.setViewportSize({width,height:900});
        await page.evaluate(value=>localStorage.setItem('sunaar-theme',value),theme);
        await page.goto(`${base}/sales/sync-health`);
        await list().getByText('BR001',{exact:true}).waitFor();
        assert.equal(await page.locator('.ax-root').getAttribute('data-theme'),theme);
        await list().getByRole('button').first().click();
        await list().getByText('SALES_OBSERVED_OWNER_REVIEW_REQUIRED',{exact:true}).waitFor();
        assert.match(await list().innerText(),/Existing ownership is preserved/);
        await list().getByText('BR003',{exact:true}).click();
        const overdueCard=list().locator('.ax-list-card').filter({has:page.getByText('BR003',{exact:true})});
        assert.match(await overdueCard.innerText(),/Needs attention/);
        assert.equal(await overdueCard.getByText('Attempt overdue',{exact:true}).count(),2);
        assert.equal(await overdueCard.getByText(`${recentFrom}, ${yesterday}`,{exact:true}).count(),1);
        assert.match(await page.locator('.report-sync-health').innerText(),/3 showroom-day checks exceeded the 10-minute attempt target/);
        assert.match(await page.locator('.report-sync-health').innerText(),/1 rejected jobs across all dates/);
        await overflow();
        const bounds=await overdueCard.evaluate(card=>{
            const box=card.getBoundingClientRect();
            const facts=[...card.querySelectorAll('.ax-list-fact-k,.ax-list-fact-v')];
            return {viewport:innerWidth,cardWidth:box.width,cardClientWidth:card.clientWidth,cardScrollWidth:card.scrollWidth,
                factsInsideCard:facts.every(node=>{const rect=node.getBoundingClientRect();return rect.left>=box.left-1&&rect.right<=box.right+1&&node.scrollWidth<=node.clientWidth+1;})};
        });
        assert.ok(bounds.cardScrollWidth<=bounds.cardClientWidth+1,'expanded card has no nested horizontal overflow');
        assert.equal(bounds.factsInsideCard,true,'all attempt labels and values remain within the card');
        assert.match(await page.locator('h1').evaluate(node=>getComputedStyle(node).fontFamily),/Roboto Condensed/);
        if(width===360){const height=await list().getByRole('button').first().evaluate(node=>node.getBoundingClientRect().height);assert.ok(height>=44);}
        if([360,905,1240].includes(width)){
            // The card can be taller than the shell's scrolling viewport. An
            // element screenshot crops sticky chrome and captures blank offscreen
            // regions; a viewport capture preserves the actual screen geometry.
            await overdueCard.locator('.ax-list-head').evaluate(node=>node.scrollIntoView({block:'start',behavior:'instant'}));
            await page.screenshot({path:path.join(output,`report-sync-health-attempts-${theme}-${width}.png`)});
            await page.locator('h1').scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(output,`report-sync-health-${theme}-${width}.png`)});
        }
        evidence.checks.push({width,theme,overflow:'none',bounds,roster:500,readOnly:true});
        if([360,905,1240].includes(width)){
            mode='error';await page.reload();await page.getByText('Could not load report health',{exact:true}).waitFor();await overflow();
            const minHeight=await page.locator('.report-sync-health-region').evaluate(node=>getComputedStyle(node).minHeight);
            mode='loading';await page.reload();await page.locator('.report-sync-health-region .ax-skel-group').waitFor();await overflow();
            assert.equal(await page.locator('.report-sync-health-region').evaluate(node=>getComputedStyle(node).minHeight),minHeight);
            mode='empty';release();await page.getByText('No branches match this view',{exact:true}).waitFor();await overflow();
            assert.equal(await page.locator('.report-sync-health-region').evaluate(node=>getComputedStyle(node).minHeight),minHeight);
            evidence.stateChecks.push({width,theme,states:['loading','empty','error'],sameContainer:true,overflow:'none'});
            mode='loaded';
        }
    }
    await page.setViewportSize({width:1240,height:900});await page.goto(`${base}/sales/sync-health`);await list().getByText('BR001',{exact:true}).waitFor();
    assert.equal(await list().locator('.ax-list-card').count(),50);
    await page.getByRole('button',{name:'Last page',exact:true}).click();await list().getByText('BR500',{exact:true}).waitFor();
    await list().getByText('BR500',{exact:true}).click();assert.match(await list().innerText(),/Not yet trading/);
    await page.getByRole('searchbox',{name:'Find branch',exact:true}).fill('BR002');await list().getByText('BR002',{exact:true}).waitFor();
    assert.equal(await list().locator('.ax-list-card').count(),1);assert.match(await list().innerText(),/Verified empty/);
    assert.deepEqual(evidence.requests[0],{from,to:today});
    mode='error';await page.getByRole('button',{name:'Refresh health',exact:true}).click();await page.getByText('Refresh failed',{exact:true}).waitFor();assert.equal(await list().getByText('BR002',{exact:true}).count(),1);
    await page.reload();await page.getByText('Could not load report health',{exact:true}).waitFor();
    mode='loading';await page.reload();await page.locator('.report-sync-health-region[aria-busy="true"]').waitFor();
    await page.locator('.report-sync-health-region .ax-skel-group').waitFor();mode='empty';release();await page.getByText('No branches match this view',{exact:true}).waitFor();
    mode='loaded';await page.getByRole('button',{name:'Refresh health',exact:true}).click();await list().getByText('BR001',{exact:true}).waitFor();
    await page.setViewportSize({width:360,height:900});await page.getByRole('button',{name:/^Filters/}).filter({visible:true}).click();
    const filters=page.getByRole('dialog',{name:'Filters',exact:true});await filters.waitFor();
    await filters.getByRole('combobox',{name:'Coverage filter',exact:true}).click();await page.getByRole('option',{name:'Needs attention',exact:true}).click();
    await page.keyboard.press('Escape');await filters.waitFor({state:'hidden'});
    assert.ok(await page.getByRole('button',{name:/^Filters/}).filter({visible:true}).evaluate(node=>node===document.activeElement),'sheet returns keyboard focus');
    await page.getByRole('searchbox',{name:'Find branch',exact:true}).fill('BR003');await list().getByText('BR003',{exact:true}).waitFor();
    assert.equal(await list().locator('.ax-list-card').count(),1,'cadence-only overdue remains in Needs attention');
    await overflow();await page.setViewportSize({width:1240,height:900});
    await page.getByRole('button',{name:'Refresh health',exact:true}).focus();
    const focus=await page.getByRole('button',{name:'Refresh health',exact:true}).evaluate(node=>({outline:getComputedStyle(node).outlineStyle,shadow:getComputedStyle(node).boxShadow}));
    evidence.focus=focus;
    assert.ok(focus.outline!=='none'||focus.shadow!=='none','focused shared action remains visible');
    await page.addScriptTag({content:await fs.readFile(new URL('../node_modules/axe-core/axe.min.js',import.meta.url),'utf8')});
    const accessibility=await page.evaluate(async()=>window.axe.run(document.querySelector('.report-sync-health'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}));
    evidence.accessibility=accessibility.violations.map(item=>({id:item.id,impact:item.impact,nodes:item.nodes.length}));assert.deepEqual(evidence.accessibility,[]);
    for(const state of ['missing','storage_not_configured','not_applicable_authoritative']){
        monitorMode=state;await page.reload();
        await page.getByText(state==='not_applicable_authoritative'?'Attempt cadence not measured in authoritative mode':'Attempt monitoring unavailable',{exact:true}).waitFor();
        await list().getByText('BR001',{exact:true}).click();
        const firstCard=list().locator('.ax-list-card').filter({has:page.getByText('BR001',{exact:true})});
        assert.equal(await firstCard.getByText(state==='not_applicable_authoritative'?'Not measured in authoritative mode':'Attempt status unavailable',{exact:true}).count(),4);
        await overflow();
    }
    const manager=await browser.newContext();
    const managerUser={id:999998,account_type:'staff',role:'manager',full_name:'Fixture Manager'};
    await manager.addInitScript(user=>{localStorage.setItem('sunaar.token','synthetic-manager');localStorage.setItem('sunaar.user',JSON.stringify(user));},managerUser);
    const previous=evidence.requests.length;
    await manager.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin!==new URL(base).origin)return route.abort();
        if(url.pathname==='/api/auth/me')return route.fulfill({json:{user:managerUser}});
        if(url.pathname==='/api/sales/sync-health')evidence.requests.push({forbidden:true});
        if(url.pathname.startsWith('/api/'))return route.fulfill({json:{data:[],count:0}});return route.continue();});
    const denied=await manager.newPage();await denied.goto(`${base}/sales/sync-health`);await denied.waitForURL('**/unauthorized');assert.equal(evidence.requests.length,previous,'non-admin cannot request health');await manager.close();
    assert.deepEqual(evidence.pageErrors,[]);assert.deepEqual(evidence.externalRequests,[]);assert.deepEqual(evidence.mutations,[]);
    console.log(JSON.stringify({checks:evidence.checks.length,stateChecks:evidence.stateChecks.length,states:['loaded','loading','empty','error','cached-error'],cadenceOnlyAttention:true,unavailableMonitoring:true,roster:500,paging:50,adminGate:true,mutations:0,externalRequests:0,accessibilityViolations:0}));
}catch(error){if(page)await page.screenshot({path:path.join(output,'report-sync-health-failure.png')}).catch(()=>{});throw error;}
finally{clearTimeout(deadline);await fs.writeFile(path.join(output,'report-sync-health-browser.json'),JSON.stringify(evidence,null,2));await browser.close();}
