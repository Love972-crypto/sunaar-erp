# Publish karne ke steps: 22-Oct-2026 (Incentive (₹): Download Excel aur "agar ye karoge to itna milega")

Ye kaam aapke aaj (22-Oct) ke teen message se hai:

- **10:30:** CSV ke saath ek aur sheet jisme har bande ki poori details ho (jaise row kholne par screen par dikhti hai), "agar ye karoge to itna ho jayega", aur **"abhi jese download ho rha h wo to chahiye he chahiye"**.
- **10:50:** **"aap samjhe na m yaha ye bhi chata hu ki agar store 80% kr leta to is value pr kitna earn hota agar (5 pr ye mil rha h to 10 pr kitna milat 11 pr kitan  or ese har incentoive pr chiaye muje ui me bhi or excel me bhi sabhi condetions ko leke bs special tage jese mt krna haa agar usne bescha h to dikhn to rha h or report me abhi aa jaye sb joki already h"**
- **11:05** (kaun dekhega?): sab, **RSO bhi**; sirf store target nahi, har incentive ke saare slab aur saari conditions; scoring active ho to scoring bhi; aur **"kal ko change ho to ye uske hisab se khud ko adjust kr le"**. Excel mein bhi yahi.

### A. "Download CSV": bilkul pehle jaisa

Wahi file, wahi columns, wahi number, wahi naam. Laptop par 8 tarah ke mahine ki CSV purane code ki CSV se byte-by-byte milayi gayi: sab same.

### B. Naya button "Download Excel"

"Download CSV" ke theek baad, aur wahin dikhta hai jahan "Download CSV" dikhta hai. File ka naam `incentive-<tab>-<mahina>.xlsx` (jaise `incentive-rso-2026-10.xlsx`). Isme **5 sheet** hain, isi kram mein:

1. **Report info:** CSV ke upar wali lines (mahina, class, view, kab bana, notes), Field aur Value mein.
2. **Payout:** bilkul CSV wale columns aur number.
3. **Details:** har bande ki khuli row ki har line, wahi shabd: Diamond / Antique (showroom share ya target / achieved), slab, "Store sale was below 80% → slab down" jaise note, Kitty ki har cycle (P1, P2, P3), Kitty on bill ke bills, Collection, Special, scoring, aur aakhir mein Total.
4. **Slab ladder:** har bande ke har slab wale incentive ka har slab (neeche C mein).
5. **If conditions met:** har condition aur "sab poora ho to" (neeche C mein).

Excel browser mein hi banta hai, usi data se jo screen par hai, isliye file hamesha screen jaisi hoti hai. Koi naya package nahi.

### C. Screen par: row kholo

Sales → Incentive (₹) par kisi bhi row ko kholo:

1. **Condition ke note ke neeche ek line,** jaise: "If store sale had reached 80%: ₹1,358 → ₹1,629 · MMK needs ₹45,00,000 more". Yaani aaj ki value par, sirf ye condition poori hoti to ye head kitna deta. "needs ₹… more" sirf mahina chalte waqt.
2. **"Slab ladder"** Diamond, Antique, Kitty aur Collection ke neeche (staff tab par Sale, Diamond, Antique, Kitty). Dabao to har slab ki table:
   - **At this rate:** us slab ka rate aaj ki value par ("5 par ye, 10 par itna, 11 par itna"). Jaise own sale ₹5,43,017 par 0.25% = ₹1,358, 0.3% = ₹1,629.
   - **If reached:** ye slab aa jata to head aur poora incentive kitna, aaj ki conditions ke saath. Jahan farak ho wahan **"If reached, all conditions met"** bhi (saari conditions poori hon to).
   - **Today:** aaj ka slab "paid today"; condition ne neeche kiya ho to "reached (−1 slab)"; mahina chalte waqt upar ke slab par "add ₹… → pays ₹… · incentive ₹…" (itna aur karoge to ye milega).
   - Kitty ki cycles hon to har cycle (P1, P2, P3) ki alag table. "add ₹…" sirf chal rahi cycle mein.
3. **"If conditions met"** card (heads ke baad): har condition jo aaj khilaf hai (ya jo inaam wali condition abhi poori nahi hui), alag-alag, aur uske poora hone par har head aur poora incentive. Phir **"If every condition were met"**, **"Top slab on every head, every condition met"**, aur scoring wale mahine mein best scoring tier par bhi. Phir har scoring tier par incentive.

**Special tag, tag bonus aur Kitty on bill par kuch nahi** ("bs special tage jese mt krna"): wo jaise aaj dikhte hain waise hi.

**Scoring:** mahina scored ho to har figure scoring ke saath hai, jaise payout.

### D. Kaun dekhega

**Jo row dekh sakta hai, wo uska ye hissa bhi** (aapka 11:05 ka jawab): RSO apni row (aur apni Excel), manager apne showroom ke log, Admin aur Super admin sab. Charon tab par: RSO, Showroom Manager, Floor Manager, Other Staff. Iska matlab **RSO ab apne heads ke slab aur rate dekhega.** Set RSO Incentive aur mahine ka plan pehle jaisa sirf Super admin aur Admin ke liye.

**Koi number code mein fix nahi:** slab, condition, cycle, scoring tier sab mahine ke Save hue plan se aate hain. Plan badlo to ye turant uske hisaab se badlega, naye publish ke bina. Ek hi baat code mein hai, pehle se: staff ka "store sale below 80%" wala niyam.

### Kya apne aap badalta hai, database, jaanch

**Payout ek rupaya bhi nahi badalta.** Har amount, total aur Finalize hua hisaab waisa hi rehta hai. Ye naye figure payout ke bagal mein bante hain. Kisi row ka naya hisaab aaj ke asli payout se paise tak na mile, to us row ka Slab ladder aur "If conditions met" **dikhta hi nahi** (galat number kabhi nahi).

**Finalize hua mahina:** saved hisaab par ye hissa nahi dikhta, aur Excel ki aakhri do sheet mein likha aata hai kyun. Admin / Super admin "View live" se dekh sakte hain. October Finalize hone ke baad RSO ko October ka ladder nahi dikhega.

**Page ka data thoda bada:** 200 RSO par compression ke baad lagbhag 160 KB, aur server par lagbhag 30 ms zyada. Page ise pehle jaise har 10 minute mein padhta hai.

**Is baar database ka koi badlav nahi hai:** koi migration nahi, koi nayi table ya column nahi, kuch Save nahi karna. Laptop par `git status` mein `backend/db` (migration, schema, `migrate.js`) ki koi file nahi badli, aur koi `package.json` nahi badla. Isliye backup (Step 2), migration (Step 4, 5) aur purana backup hatana (Step 9) is baar nahi hain. Web (screen) aur backend dono badle hain, isliye Step 6 (build) aur Step 7 (restart) zaroori hain. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai (22-Oct, dopahar tak):

- Server ke saare test: 2032 mein se 1721 pass, 0 fail. Baaki 311 database wale test hain, jo local database na hone se skip hote hain.
- Naya hissa hata kar 312 payout purane code (`b4a6a69`) jaise hi, paise tak: payout nahi badla.
- Lagbhag 2,600 "agar" wale figure asli engine se dobara nikaal kar milaye gaye.
- RSO login ko sirf apni row ka hissa milta hai, manager ko sirf apne showroom ka.
- Web ke test 1018/1018, build theek.
- Naye Excel writer ki files laptop ke Excel 16 mein bina "repair" message ke khulin.

Teen alag reviewers ne ise todne ki koshish ki; unki galtiyan theek ki gayin (OWNER_DECISIONS batch 32 mein list). Browser wali jaanch aur aapke laptop ke Excel mein file kholna `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` mein dekho. **Asli data par kuch bhi nahi jaancha gaya.** Asli data par pehli jaanch aap neeche "Publish ke baad" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: screenshot aur ek CSV (3 minute)

1. Sales → Incentive (₹) kholo, mahina **September 2026**, **RSO** tab. Upar ke "Total incentive" ka screenshot le lo. Agar "View live" button dikhe to use dabao aur us total ka bhi screenshot le lo.
2. Usi September RSO tab par **"Download CSV"** dabao aur file sambhal kar rakh lo (naam badal do, jaise `sep-pehle.csv`). Step 8 mein isse milana hai.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` mein "TAYAAR" likha ho (22-Oct, 12:45 se likha hai).

Laptop par `.mcp.json` bhi badli hui dikhti hai. Wo is kaam ka hissa nahi hai, isliye is baar `git add -A` **nahi**: sirf is kaam ki files jodi jaati hain.
```
git add backend/src/services/incentiveWhatIf.js backend/src/services/targets.service.js backend/test/incentiveWhatIf.test.js docs/deploy/PUBLISH_STEPS_2026-10-22.md docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md docs/implementation/OWNER_DECISIONS_2026-09-14.md docs/implementation/RELEASE_NOTES_2026-10.md web/src/anvatrix/targets-bridge.css web/src/pages/targets/RsoIncentivePayout.jsx web/src/pages/targets/payoutWorkbook.js web/src/pages/targets/targetEditorModel.js web/src/utils/xlsxWriter.js web/test/fixtures/payout-what-if-sample.json web/test/payout-excel-what-if.browser.mjs web/test/payout-workbook.test.mjs web/test/target-editor-model.test.mjs web/test/xlsx-writer.test.mjs
```
```
git commit -m "Incentive (₹): Download Excel beside Download CSV (Report info, Payout = the CSV, Details = the expanded row, Slab ladder, If conditions met); every slab of every head and Kitty cycle on today's figures, if reached with today's conditions and with all conditions met, each condition on its own, all-met / top-slab / best-score totals, all scored; shown to everyone who sees the row; payouts and the CSV unchanged" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.
Agar ye kaam aap pehle hi commit kar chuke hain, to commit wali command `nothing to commit` kahegi. Ye theek hai: seedhe push wali command chalao.

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna, kuch nahi badalta)
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list
```
**Theek hai agar:**
- pehli line mein `76e8d18` ho (19-Oct ka publish, "What Is Sold: one row and one Qty 1 line per showroom + vendor + vendor tag id ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho.

**Agar pehli line mein `76e8d18` nahi hai:**
- **`b4a6a69` hai:** matlab 19-Oct ka publish ([PUBLISH_STEPS_2026-10-19.md](PUBLISH_STEPS_2026-10-19.md)) server par nahi hua. Koi baat nahi: wo bhi sirf code tha. Isi file ke steps aage chalao: Step 3 ka pull wo kaam bhi saath le aayega. Baad mein us file ka Step 8 aur "Publish ke baad: pehla asli send" bhi dekh lena.
- **`cd23813` hai:** matlab 16-Oct ka doosra publish ([PUBLISH_STEPS_2026-10-16b.md](PUBLISH_STEPS_2026-10-16b.md)) aur 19-Oct ka publish, dono nahi hue. Dono sirf code the, isliye isi file ke steps aage chalao. Baad mein dono file ka Step 8 bhi dekh lena.
- **`a1af44c` hai:** matlab 16-Oct ka pehla publish bhi nahi hua. Yahan ruk jao. Pehle [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ka "Server par" wala hissa poora karo: usmein backup (Step 2) aur migration (Step 5) hain. Us file ka Step 3 wala pull ye naya kaam bhi saath le aayega. Phir yahan Step 8 se check karna.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein is kaam ka commit aaye: `Incentive (₹): Download Excel beside Download CSV ...` (hash wahi jo laptop par commit ke baad `git log --oneline -1` dikhaye). Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

Is baar `npm run migrate` **mat chalao**: koi migration nahi hai.

### Step 6: naya web app banana (build)
```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```
**Theek hai agar:** `✓ built in ...` aaye, aur aakhir mein `dist-new/index.html` likha aaye. Chalta hua `dist` tab tak nahi chhua jata.

### Step 7: restart (5–10 second)
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```
**Theek hai agar:** `Sirf purane dist me: kuch nahi` aaye, pm2 mein `sunaar-erp-api` `online` dikhe, aur logs mein baar-baar koi error na ho. Restart sirf `sunaar-erp-api` ka hota hai; `sunaar-api` aur `anvatrix-backend` alag app hain, unhe kabhi restart nahi karna.

### Step 8: app check karna
- Browser mein app ka page ek baar **refresh** karo. Home aur Sales Dashboard pehle jaise khulen.
- Sales → Incentive (₹) → **September 2026** → RSO tab: "Total incentive" publish se pehle wale screenshot jaisa ho, aur "View live" dabane par bhi wahi.
- Wahin **"Download CSV"** dabao aur nayi file ko `sep-pehle.csv` ke saath Excel mein kholo: **wahi columns, usi kram mein, wahi number**. Sirf "Computed …" wali line ka time alag ho sakta hai (wo file banne ka time hai).
- "Download CSV" ke theek baad naya button **"Download Excel"** dikhe. Use dabao: file `incentive-rso-2026-09.xlsx` aaye. Excel mein kholo:
  - koi "We found a problem with some content" / repair wala message **na** aaye;
  - neeche **5 sheet**: Report info, Payout, Details, Slab ladder, If conditions met;
  - **Payout** sheet ke number `sep-pehle.csv` jaise hon.
  - Agar September finalized hai, to "Slab ladder" aur "If conditions met" mein ek hi line hogi ki kyun nahi hai ("Worked out on live figures only: use View live on the page."). Ye sahi hai.
- Ek baar ye bhi chalao (sirf padhta hai, kuch nahi badalta):
```
pm2 logs sunaar-erp-api --lines 300 --nostream | grep "what-if"
```
  **Theek hai agar:** kuch na aaye. Agar "[what-if] … row(s) did not reproduce the payout exactly …" ya "[what-if] not worked out …" aaye, to payout phir bhi sahi hai (us row ka sirf ladder nahi dikhta), par wo line copy karke bhejo.

**Ruk jao aur screenshot bhejo agar:**
- September ka total screenshot se alag aaye;
- nayi CSV ke columns ya number `sep-pehle.csv` se alag hon;
- Excel file na khule, ya repair ka message aaye, ya 5 sheet na hon.

## Publish ke baad: October ki ek RSO row dekhna

**Sales → Incentive (₹) → October 2026 → RSO tab.** Aisa RSO kholo jiski Diamond ya Antique line ke neeche "Store sale was below 80% → slab down" jaisa note ho.

1. **Note ke theek neeche nayi line:** "If store sale had reached 80%: ₹… → ₹… · … needs ₹… more". Pehla ₹ aaj ki rakam hai (upar wali line ki rakam jaisa), doosra condition poori hone par.
2. **"Slab ladder"** (Diamond ke card ke neeche) dabao:
   - utni lines jitne October ke plan mein Diamond ke slab hain;
   - aaj wale slab par "paid today" (slab down ho to jis slab tak pahuncha uspar "reached (−1 slab)");
   - **calculator se:** "At this rate" = aaj ki value × us slab ka rate (jaise ₹5,43,017 × 0.25% = ₹1,358);
   - upar ke slab par "add ₹… → pays ₹… · incentive ₹…".
3. **Kitty ka "Slab ladder":** har cycle ki alag table (P1 · 1–10 Oct, P2 · 11–20 Oct, P3 · 21–31 Oct). Aaj P1 aur P2 beet chuke hain, isliye unmein "add ₹…" nahi; sirf P3 (chal raha hai) mein.
4. **"If conditions met"** card (heads ke baad): har condition ki ek line "Incentive ₹… → ₹… (+₹…)" ke saath, phir "If every condition were met" aur "Top slab on every head, every condition met". October scored hai to best scoring tier wali line aur har tier ki rakam bhi.
5. **Showroom Manager** tab par ek row kholo: "Sale" ke neeche bhi "Slab ladder" ho.
6. **October RSO tab par "Download Excel"**: Slab ladder aur If conditions met sheet mein har RSO ki lines hon, aur wahi number jo screen par.

October live hai, uski rakam din bhar sales aane se badalti rehti hai. Isliye "payout nahi badla" ka milan upar Step 8 mein September par kiya gaya hai.

**RSO ke login se:** kisi ek RSO se kaho ki apne login se Sales → Incentive (₹) → October kholke dikhaye (ya uske phone ka screenshot bhejo). Usmein **sirf uski apni row** ho, aur row kholne par uska "Slab ladder" aur "If conditions met". Uska "Download Excel" bhi sirf uski row deta hai.

**Ruk jao aur screenshot bhejo agar:**
- RSO ke login mein kisi aur ki row ya kisi aur ka ladder dikhe;
- ladder ka koi number calculator se na mile (us row ka screenshot ladder khol kar bhejo, kuch mat badlo);
- kuch rows mein ladder ho aur kisi ek mein bilkul na ho (upar Step 8 wali `grep "what-if"` bhi chalao aur dono bhejo).

## Purana khula page

- **Incentive (₹) ka jo page publish se pehle khula tha**, usmein "Download Excel", ladder aur "If conditions met" nahi honge. Page refresh karo.
- **Phone ki app (Android):** alag se install ki hui app mein ye tab tak nahi aayega jab tak nayi app (APK) install nahi hoti. Rakam sahi hai. Browser se kholne par ye dikkat nahi hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai.

**Is publish ki ek khaas baat:** database mein kuch nahi badla, isliye wapas jaane mein migration nahi chahiye. Wapas jaate hi "Download Excel", ladder aur "If conditions met" chale jayenge; payout aur "Download CSV" waise hi rahenge, kyunki ye kaam unhe badalta hi nahi. Ye code padh kar likha hai, chala kar nahi dekha gaya.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: September RSO total ka screenshot aur `sep-pehle.csv` | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 3 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 (CSV same, Excel 5 sheet, `grep "what-if"` khaali) | | abhi baaki | |
| October ki ek RSO row: condition line, Slab ladder, If conditions met | | abhi baaki | |
| RSO ke login se apni row aur ladder dekha | | abhi baaki | |
