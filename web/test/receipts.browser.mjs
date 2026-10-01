import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import {assertPhoneLayout,PHONE_WIDTHS} from './helpers/mobile-probe.mjs';
import {DIALOG_CHECKS,settleAnimations} from './helpers/phone-touch.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES||'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules','playwright'));
const base=process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174';
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
/* SUNAAR_QA_EVIDENCE_DIR through helpers/evidenceDir.mjs (a scratch folder on check runs); unset, the canonical evidence folder. */
const output=evidenceDir();
const report={fixtureOnly:true,viewports:[],failures:[],flows:[],phoneLayout:[]};
const user={id:999999,sub:999999,account_type:'admin',role:'super_admin',full_name:'Receipt QA Fixture',branch_ids:[4]};
const order={id:99,order_no:'QA-ORDER-99',branch_id:4,branch_code:'TEST',branch_name:'Fixture Showroom',vendor_id:2,vendor_name:'Fixture Vendor',status:'completed',status_display:'Completed',order_type:'catalog',created_at:'2026-09-12T06:00:00Z',items:[{id:21,quantity:20,snapshot_name:'Gold Ring',snapshot_master_category:'gold-plain',snapshot_vendor_tag_id:'PRODUCT-A',snapshot_net_weight:5}]};
const commitment={id:51,order_line_id:21,scope_id:8,branch_id:4,product_label:'Ring',committed_pcs:20,cancelled_pcs:0,reflected_pcs:0};
const receipt={id:31,source_reference:'QA-INWARD-1',received_at:'2026-09-13T06:00:00Z',state:'verified',reason:'Fixture receipt awaiting stock',lines:[{id:41,order_line_id:21,quantity:2,receipt_reflected_pcs:0,condition:'accepted',stock_tag_ids:['TAG-A','TAG-B']}],exception_code:'RECEIPT_RECONCILIATION_PENDING',exception_details:{items:[{tag:'TAG-A',code:'RECEIPT_TAG_PREEXISTING'},{tag:'TAG-B',code:'RECEIPT_TAG_NOT_IN_STOCK'}]}};
const reuseReceipt={id:33,source_reference:'QA-REUSE-1',received_at:'2026-09-13T07:00:00Z',state:'exception',reason:'Corrected delivery reusing reversed tags',lines:[{id:43,order_line_id:21,quantity:1,receipt_reflected_pcs:0,condition:'accepted',stock_tag_ids:['TAG-R1'],reconciliations:[]}],exception_code:'RECEIPT_TAG_PREVIOUSLY_REVERSED',exception_details:{message:'These tags were reflected by a receipt that was later reversed. An approver must confirm reusing them.',tags:['TAG-R1']}};
let mode='normal',orderStatus='completed',recordAttempts=[],verifyBodies=[],receiptState=structuredClone(receipt),reuseState=structuredClone(reuseReceipt);
try{
    /* A phone is a touch screen: Anvatrix sizes 44px touch targets by pointer (bundle.css @media (pointer: coarse)). */
    const context=await browser.newContext({hasTouch:true});
    await context.addInitScript(user=>{localStorage.setItem('sunaar.token','isolated-receipt-fixture');localStorage.setItem('sunaar.user',JSON.stringify(user));},user);
    await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.pathname.startsWith('/api')){
            if(url.pathname.endsWith('/auth/me'))return route.fulfill({json:{user}});
            if(url.pathname==='/api/vendors/orders/99')return route.fulfill({json:{data:{...order,status:orderStatus}}});
            if(url.pathname==='/api/vendors/orders/99/receipts'){
                if(route.request().method()==='POST'){
                    recordAttempts.push(route.request().postDataJSON());
                    if(recordAttempts.length===1)return route.fulfill({status:503,json:{message:'Receipt was not confirmed. Retry this reference.'}});
                    return route.fulfill({json:{data:{id:32,state:'recorded'}}});
                }
                if(mode==='error')return route.fulfill({status:503,json:{message:'Receipt controls are temporarily unavailable.'}});
                // OWNER_DECISIONS batch 8 (U200 d, e): the panel's represented-in-stock and legacy marks.
                const receipt_marks=mode==='empty'?{represented_in_stock:null,legacy:null}:{represented_in_stock:{state:'represented_in_stock',label:'Represented in stock',lines:[{order_line_id:22,evidence_date:'2026-08-30'}],all_lines:false},legacy:{label:'Legacy: starting stock unknown',order_line_ids:[21]}};
                return route.fulfill({json:{receipt_marks,data:mode==='empty'?[]:[receiptState,reuseState],commitments:[commitment],receiving_branches:[{id:4,code:'TEST',name:'Fixture Showroom',active_since:'2020-01-01'}],scope_options:[{id:8,branch_id:4,product_label:'Ring',min_weight:0,max_weight:10,measurement_basis:'net_weight_g'}]}});
            }
            if(url.pathname.endsWith('/receipts/31/reconcile')){receiptState={...receiptState,state:'reconciled',exception_code:null,exception_details:null,newly_reflected_pcs:2,lines:receiptState.lines.map(line=>({...line,receipt_reflected_pcs:2,/* U200 (a): the KHO first-arrival route the server records on the reconciliation (stockReceipt.service.js:616). */
                reconciliations:[{id:71,stock_tag_id:'TAG-A',state:'reflected',reconciled_at:'2026-09-14T06:30:00Z',source_reference:'QA-SNAP-1',stock_evidence:{measurement:5,basis:'net_weight_g',delivery_route:{kind:'first_arrival_at_warehouse',rule:'OWNER_DECISIONS batch 8 U200 (a)',order_sent_date:'2026-09-10',first_arrival_date:'2026-09-11',first_arrival_branch_id:7,first_arrival_branch_code:'KHO'}}},{id:72,stock_tag_id:'TAG-B',state:'reflected',reconciled_at:'2026-09-14T06:30:00Z',source_reference:'QA-SNAP-1',stock_evidence:{measurement:5,basis:'net_weight_g'}}]}))};return route.fulfill({json:{data:receiptState}});}
            if(url.pathname.endsWith('/receipts/33/verify')){
                verifyBodies.push(route.request().postDataJSON());
                reuseState={...reuseState,state:'verified',exception_code:null,exception_details:null};
                return route.fulfill({json:{data:reuseState}});
            }
            return route.fulfill({json:{data:[],rows:[],resources:[],pagination:{page:1,perPage:15,total:0,pages:0}}});
        }
        if(url.origin!==new URL(base).origin)return route.abort();return route.continue();
    });
    const page=await context.newPage();page.on('pageerror',e=>report.failures.push(e.message));
    /* Receipts are RecordList cards (batch 18): the head button is the disclosure; the collapsed body stays in the DOM, so open it explicitly. */
    const receiptCard=(section,ref)=>section.locator('.ax-list-card').filter({has:page.locator('.ax-list-title',{hasText:ref})});
    const openReceipt=async(section,ref)=>{const head=receiptCard(section,ref).locator('button.ax-list-head');if(await head.getAttribute('aria-expanded')!=='true')await head.click();await receiptCard(section,ref).and(page.locator('[data-open="true"]')).waitFor();};
    for(const width of [360,390,430,768,1024,1280,1440,1920]){
        await page.setViewportSize({width,height:900});await page.goto(`${base}/vendors/orders/99`);
        const section=page.getByRole('region',{name:'Receipt Verification'});await section.getByRole('heading',{name:'Receipt Verification'}).waitFor();
        await section.getByRole('button',{name:'Record receipt',exact:true}).waitFor({state:'visible'});
        await openReceipt(section,'QA-INWARD-1');
        await section.getByText('TAG-B: The received tag has not appeared in stock.').waitFor();
        await section.getByText('TAG-A: This tag moved in from another showroom, or was already in stock (a warehouse included) before the order was sent, so it is not a new vendor delivery.').waitFor();
        /* U200 (d, e): the represented-in-stock mark and a Legacy chip on the receipt line of a commitment without its baseline. */
        await section.getByText('1 order line was recorded by a reviewer as already in stock.').waitFor();
        await section.getByText('1 order line has no starting-stock baseline.').waitFor();
        assert.equal(await section.getByText(/order lines (were|have)/).count(),0,'a single order line is never pluralised');
        await section.locator('.order-receipts__summary .ax-list-meta',{hasText:'Legacy'}).first().waitFor();
        assert.ok(await receiptCard(section,'QA-INWARD-1').locator('.order-receipts__detail .ax-list-meta',{hasText:'Legacy'}).count()>=1,'the receipt line of a legacy commitment carries the Legacy chip');
        assert.equal(await section.getByText('Provisional default',{exact:false}).count(),0,'owner-confirmed rules are never called provisional');
        const geometry=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));assert.ok(geometry.scrollWidth<=width,`Page overflow at ${width}`);
        /* Phone layout (owner request 24-Sep-2026): the order with a receipt open, then the Record Receipt drawer, on this touch screen. */
        if(PHONE_WIDTHS.includes(width))await assertPhoneLayout(page,`/vendors/orders/99 receipts ${width}`,{results:report.phoneLayout});
        await section.getByRole('button',{name:'Record receipt',exact:true}).click();
        const drawer=page.getByRole('dialog',{name:'Record Receipt',exact:true});await drawer.getByLabel('Receipt reference').waitFor();
        await drawer.getByLabel('Receipt reference').fill('QA-DRAFT');
        const bounds=await drawer.getByRole('button',{name:'Record receipt',exact:true}).boundingBox();if(width<768)assert.ok(bounds.height>=44&&bounds.width>=44,`Mobile save target ${width}`);
        assert.ok(await drawer.evaluate(el=>el.scrollWidth<=el.clientWidth),`Drawer overflow at ${width}`);
        if(PHONE_WIDTHS.includes(width)){await settleAnimations(page);await assertPhoneLayout(page,`Record Receipt drawer ${width}`,{results:report.phoneLayout,checks:DIALOG_CHECKS});}
        if([360,1440].includes(width))await page.screenshot({path:path.join(output,`receipts-form-${width}.png`),fullPage:true});
        await page.keyboard.press('Escape');const confirm=page.getByRole('alertdialog',{name:'Discard Receipt Draft?'});await confirm.getByText('Discard unsaved receiving details for QA-ORDER-99?').waitFor();await confirm.getByRole('button',{name:'Discard draft'}).click();
        await drawer.waitFor({state:'hidden'});
        // The approver reuse checkbox stays inside the page width and meets the touch target.
        await openReceipt(section,'QA-REUSE-1');
        const reuse=section.getByRole('checkbox',{name:'Reuse tags from a reversed receipt'});await reuse.waitFor();
        const reuseBounds=await reuse.locator('xpath=ancestor::label[1]').boundingBox();
        if(width<768)assert.ok(reuseBounds.height>=44,`Reuse checkbox touch target ${width}`);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Page overflow with reuse row at ${width}`);
        report.viewports.push({...geometry,mobileSaveHeight:bounds.height,reuseLabelHeight:reuseBounds.height});
    }
    await page.setViewportSize({width:1440,height:900});
    const section=page.getByRole('region',{name:'Receipt Verification'});
    await openReceipt(section,'QA-INWARD-1');await receiptCard(section,'QA-INWARD-1').getByRole('button',{name:'Check stock proof'}).click();await receiptCard(section,'QA-INWARD-1').locator('.ax-list-head').getByText('Reflected in stock',{exact:true}).waitFor();report.flows.push('Pending stock proof resolves only after API confirms reconciliation.');
    /* CLEANUP-R1-G2-FU2 (4): the reconciliation states the KHO first-arrival route when the server recorded one, and stays silent when it did not. */
    await section.getByText('First arrived at KHO on 11-Sep-2026',{exact:false}).waitFor();
    assert.equal(await section.getByText('First arrived at',{exact:false}).count(),1,'the tag with no delivery route prints no arrival line');
    report.flows.push('A reconciliation with a KHO first-arrival route names it; one without prints nothing.');
    await section.getByRole('button',{name:'Record receipt',exact:true}).click();const drawer=page.getByRole('dialog',{name:'Record Receipt',exact:true});
    await drawer.getByLabel('Receipt reference').fill('QA-RETRY');
    await drawer.getByRole('combobox',{name:'Expected order item'}).click();await page.getByRole('option',{name:'Gold Ring',exact:true}).click();
    await drawer.getByLabel('Actual stock tags').fill('NEW-TAG-1\nNEW-TAG-2');await drawer.getByLabel('Receipt note').fill('Actual fixture delivery');
    await drawer.getByRole('button',{name:'Record receipt',exact:true}).click();await drawer.getByText('Receipt was not confirmed. Retry this reference.').waitFor();
    await drawer.getByRole('button',{name:'Record receipt',exact:true}).click();await drawer.waitFor({state:'hidden'});assert.equal(recordAttempts.length,2);assert.deepEqual(recordAttempts[0],recordAttempts[1]);report.flows.push('Uncertain receipt save preserves exact reference, timestamp and tags for retry.');

    const reuseToggle=section.getByRole('checkbox',{name:'Reuse tags from a reversed receipt'});
    await openReceipt(section,'QA-REUSE-1');
    await section.getByText('Tags needing review: TAG-R1').waitFor();
    await section.getByText('These tags were reflected by a receipt that was later reversed. An approver must confirm reusing them.').waitFor();
    await reuseToggle.check();
    await receiptCard(section,'QA-REUSE-1').getByRole('button',{name:'Verify receipt',exact:true}).click();
    const verifyDialog=page.getByRole('alertdialog',{name:'Verify Receipt'});
    await verifyDialog.getByText(/You are approving reuse of tags from a reversed receipt: TAG-R1\./).waitFor();
    await verifyDialog.getByLabel('Reason (required)').fill('Approver reviewed the reversal');
    await verifyDialog.getByRole('button',{name:'Verify receipt',exact:true}).click();await verifyDialog.waitFor({state:'hidden'});
    await receiptCard(section,'QA-REUSE-1').locator('.ax-list-head').getByText('Awaiting stock proof',{exact:true}).waitFor();
    assert.deepEqual(verifyBodies,[{reason:'Approver reviewed the reversal',acknowledge_reused_tags:true}]);
    report.flows.push('Approver reuse of reversed tags is an explicit checkbox sent as acknowledge_reused_tags with the verification.');

    orderStatus='pending_approval';await page.reload();
    await section.getByText(/pcs still committed/).waitFor();
    assert.equal(await section.getByRole('button',{name:'Record receipt',exact:true}).isDisabled(),true,'pending_approval orders cannot record receipts');
    orderStatus='completed';report.flows.push('Record receipt is disabled until the order is sent to the vendor.');
    mode='empty';await page.reload();await section.locator('.ax-list-empty').getByText('No receipts recorded').waitFor();assert.equal(await section.getByText('No receipts recorded',{exact:true}).count(),1,'the empty state renders once');await section.getByRole('navigation',{name:'Pagination'}).waitFor();report.flows.push('Empty state retains receipt list and pager.');
    mode='error';await page.reload();await page.getByText('Receipt controls are temporarily unavailable.').waitFor();report.flows.push('Load error presents source message and retry in receipt region.');
    assert.deepEqual(report.failures,[]);
}finally{await browser.close();await fs.writeFile(path.join(output,'receipts-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report,null,2));
