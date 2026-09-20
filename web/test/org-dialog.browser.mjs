import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url); const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174'; const output = evidenceDir();
const report = { fixtureOnly: true, checks: [], errors: [], apiRequests: [] };
await assertFixtureServer(base);
 const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
 const context = await browser.newContext(); await context.route('**/*', route => { const url = new URL(route.request().url()); if (url.pathname.startsWith('/api/')) { report.apiRequests.push(url.pathname); return route.abort(); } return url.origin === new URL(base).origin ? route.continue() : route.abort(); });
 const page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000); page.on('pageerror', error => report.errors.push(error.message));
 for(const width of [360,390,430,768,1024,1280,1440,1920]) {
  console.log(`Shared dialog viewport ${width}`); await page.setViewportSize({width,height:900}); await page.goto(`${base}/test/fixtures/org-dialog.html`);
  await page.getByRole('button',{name:'Open shared drawer',exact:true}).click(); const drawer = page.getByRole('dialog',{name:'Shared fixture drawer',exact:true});
  await page.waitForFunction(() => document.activeElement?.getAttribute('type') === 'text');
  const close = drawer.getByRole('button',{name:'Close',exact:true}); const box = await close.boundingBox(); const svg = await close.locator('svg').boundingBox(); assert.ok(box.width>=44 && box.height>=44 && svg.width>=10 && svg.height>=10);
  const primary = drawer.getByRole('button',{name:'Review fixture action',exact:true}); assert.equal(await primary.evaluate(button => getComputedStyle(button).backgroundImage),'none');
  await drawer.getByRole('textbox',{name:'Fixture reference',exact:true}).fill('0008'); await primary.click(); const confirmation=page.getByRole('alertdialog',{name:'Shared fixture confirmation',exact:true}); await confirmation.waitFor();
  const confirmSvg=await confirmation.getByRole('button',{name:'Close',exact:true}).locator('svg').boundingBox(); assert.ok(confirmSvg.width>=10 && confirmSvg.height>=10);
  await page.keyboard.press('Tab'); assert.equal(await confirmation.evaluate(element => element.contains(document.activeElement)),true); await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim()==='Review fixture action'); await page.keyboard.press('Escape'); await page.waitForFunction(() => document.activeElement?.textContent?.trim()==='Open shared drawer');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth+1),true);
  await page.getByRole('button',{name:'Open shared upload',exact:true}).click(); const upload=page.getByRole('dialog',{name:'Shared fixture upload',exact:true});
  const uploadSvg=await upload.getByRole('button',{name:'Close upload',exact:true}).locator('svg').boundingBox(); assert.ok(uploadSvg.width>=10 && uploadSvg.height>=10); await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim()==='Open shared upload'); report.checks.push({width,visibleCloseIcons:'pass',canonicalPrimary:'pass',nestedFocusTrapAndRestore:'pass',uploadFocusReturn:'pass'});
 }
 await page.getByRole('button',{name:'Open shared upload',exact:true}).click(); const upload=page.getByRole('dialog',{name:'Shared fixture upload',exact:true});
 await upload.locator('input[type=file]').setInputFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from('Fixture column\nfixture\n')});
 await upload.getByRole('button',{name:'Upload',exact:true}).evaluate(button => {button.click();button.click();}); await page.waitForFunction(()=>Boolean(window.orgDialogFixture)); assert.equal(await page.getByTestId('calls').textContent(),'1'); await page.keyboard.press('Escape'); assert.equal(await upload.isVisible(),true);
 await page.evaluate(()=>window.orgDialogFixture.reject(new Error('Synthetic upload failure'))); await upload.getByText('Synthetic upload failure',{exact:true}).waitFor();
 await upload.getByRole('button',{name:'Upload',exact:true}).click(); await page.waitForFunction(()=>document.querySelector('[data-testid=calls]').textContent==='2'); await page.evaluate(()=>window.orgDialogFixture.resolve({inserted:null,skipped:0,errors:[]}));
 await upload.getByText('Inserted: Not reported · Updated: Not reported · Row errors: 0',{exact:true}).waitFor(); await upload.getByText('Skipped: 0.',{exact:true}).waitFor(); await upload.getByRole('button',{name:'Done',exact:true}).click();
 await page.getByRole('combobox',{name:'Fixture result mode',exact:true}).click(); await page.getByRole('option',{name:'Legacy void return',exact:true}).click();
 await page.getByRole('button',{name:'Open shared upload',exact:true}).click(); await upload.locator('input[type=file]').setInputFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from('Fixture column\nfixture\n')}); await upload.getByRole('button',{name:'Upload',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('[data-testid=calls]').textContent==='3'); assert.equal(await upload.getByRole('button',{name:'Upload',exact:true}).isEnabled(),true); assert.equal(await upload.getByRole('region',{name:'Upload result',exact:true}).count(),0);
 report.checks.push({duplicatePendingGuard:'pass',failedUploadRetry:'pass',missingCountsAndZeroSkipped:'pass',legacyVoidRetainsRetry:'pass'}); assert.deepEqual(report.errors,[]); assert.deepEqual(report.apiRequests,[]);
} catch(error) {report.failure=error.message;throw error;} finally {await browser.close();await fs.writeFile(path.join(output,'org-dialog-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report,null,2));
