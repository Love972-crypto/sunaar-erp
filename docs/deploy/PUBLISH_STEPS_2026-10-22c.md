# Publish karne ke steps: 22-Oct-2026, teesra publish (Incentive (₹): Excel mein har head ki alag sheet)

Ye kaam aapke aaj (22-Oct) 14:55 ke message se hai. Dopahar wala kaam (saral design) aapne `5211545` mein commit, push aur publish kar diya tha; 14:55 par aapne usi ki October wali Excel ki "Details" sheet ka screenshot bheja. Uske baad:

- **14:55:** **"excel me kuch samjh he nhi aa rha h yaar Muje Diamond, PJWS, Kitty ka alag alag sheet bna do yaar samjh he nhi aa rha h colon wise chaiye muje or easy to understand chaiye target ach posibilty ke sath abhi gichpich hui h"**
- **15:00** (design dekh kar): **"Aisa banao, purani 2 sheet hata do"**

### A. Sirf "Download Excel" badla

**Hat gayi:** "Details" aur "Slab table" sheet.

**Nayi: har head ki alag sheet,** har bande ki ek row, har cheez ka alag column. Sheet isi kram mein:

- **RSO tab:** Report info, Payout, **Diamond**, **Antique - PJWS**, **Kitty**, **Collection**, **Kitty on bill**, **Scoring**, What you could get.
- **Staff tab** (Showroom Manager, Floor Manager, Other Staff): Report info, Payout, **Sale**, **Diamond**, **Antique - PJWS**, **Kitty**, **Scoring**, What you could get.

Sheet tabhi aati hai jab file mein kisi ka wo head ho (Scoring tabhi jab mahina scored ho). Excel sheet ke naam mein "/" nahi lene deta, isliye naam "Antique - PJWS" hai. Report info, Payout (bilkul CSV jaisa) aur What you could get pehle jaise hain.

**Har head sheet, baayein se daayein:** Emp Code, Name, Showroom → kis par mapa jata hai (Target, Achieved, Ach %; ya showroom share wale head par Showroom Diamond sale, Showroom total sale, Showroom share %, Own sale) → Condition → Slab now → pay → head ka incentive (Payout sheet jaisa) → **possibility**: har slab ka "At 0.25% (₹)" aaj ki value par, "If store sale reaches 80% (₹)", aur "Next slab: sell more / paid at / you get" (wahi next slab jo page par dikhta hai).

Diamond sheet mein ek RSO ki row aisi dikhti hai (nakli data, column upar se neeche likhe hain):
```
Showroom Diamond sale (₹)        72,87,216
Showroom total sale (₹)          9,40,44,430
Showroom share %                 7.74
Own sale (₹)                     5,43,017
Condition                        Store sale below 80% → 1 slab down
Slab now                         0.25%
Slab pay (₹)                     1,358
Diamond incentive (₹)            1,358
At 0.2% (₹)                      1,086
At 0.25% (₹)                     1,358
At 0.3% (₹)                      1,629
At 0.35% (₹)                     1,901
If store sale reaches 80% (₹)    1,629
Next slab: sell more (₹)         23,52,475
Next slab: paid at               0.3% (1 slab down)
Next slab: you get (₹)           8,686
```

- **Kitty:** har cycle ka apna group (P1, P2, P3: Target, New Value, Ach %, PreMature, Old Cycle Premature, Final Value, Slab, Pays), phir Kitty incentive. Possibility sirf chal rahi cycle ki: "P3 next slab: add Kitty (₹)", "P3 next slab: paid at", "P3 next slab: you get (₹)". Ek cycle wale mahine mein cut ka apna column ("Cut (₹)").
- **Kitty on bill:** har bill ki ek row (Bill no, Bill showroom, Date, Bill, mahine ka measure, Paid as, RSOs on bill, Your share paise ke saath). Zyada bill hon to aakhir mein "+ N more bills".
- **Scoring:** Score %, Payout %, Base aur Final incentive, har parameter ka actual, target, ach %, weight, score, aur upar ke har score tier par incentive.
- Khaali cell ka matlab "lagu nahi" (kabhi ₹0 nahi). Upar ki header row aur Emp Code, Name, Showroom scroll karne par apni jagah rehte hain.

### B. Beeta ya finalized mahina

Head sheets mein figure aate hain, possibility wale column nahi, aur upar ek line: "This month is over, so there are no possibility columns." (chalte mahine ko finalize kiya ho to "Possibility columns are worked out on live figures only …"). What you could get mein pehle jaisi ek line: "This month is over, so there is nothing more to reach."

### Kya apne aap badalta hai, database, jaanch

**Payout ek rupaya bhi nahi badalta. "Download CSV" wahi file. Page aur server bhi nahi badle:** sirf Excel banane wala web ka code badla.

**Is baar database ka koi badlav nahi hai:** koi migration nahi, koi nayi table ya column nahi, kuch Save nahi karna. Is kaam mein `backend` ki koi file nahi badli, aur koi `package.json` nahi badla. Isliye backup (Step 2), migration (Step 4, 5) aur purana backup hatana (Step 9) is baar nahi hain. Step 6 (build) zaroori hai. Step 7 mein naya `dist` lagana zaroori hai; restart is kaam ke liye zaroori nahi (server nahi badla), par Step 7 wahi purani aazmayi hui command hai jo har publish mein chali hai (5–10 second), isliye use waisa hi rakha. Agar Step 0 mein purana commit nikle to wahi restart server wala pichhla badlav bhi chalu kar deta hai. Koi naya package nahi, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** laptop par nakli data par (22-Oct, 15:00 ke baad):

- Web ke test 1,031/1,031; Excel sheet aur Excel writer wale test 55/55 (file SheetJS se wapas padh kar). Build theek.
- CSV ka code `5211545` jaisa hi hai, aur CSV byte-by-byte wala test rakha gaya.
- Payout, What you could get aur Report info ("Sheets" line chhod kar) `5211545` jaise, cell-by-cell, 7 nakli payout par.
- Sheet ke figure page se milaye (4 nakli data set): "At …" column, "Slab now" aur "Next slab" page ki slab table jaise; Kitty P3 ka next slab page jaisa (₹20,500 → ₹615).

Ek reviewer ne 8 baatein pakdi, 7 theek ki gayin (OWNER_DECISIONS batch 34 mein list). Aathvi: browser wala test purani sheet ("Details", "Slab table") dhoondhta tha; 15:53 par use nayi sheets ke hisaab se dobara likha gaya. Browser test, aapke laptop ke Excel mein file kholna aur aakhri jaanch `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ke "Round 3" mein dekho. **Asli data par kuch bhi nahi jaancha gaya.** Asli data par pehli jaanch aap neeche "Publish ke baad" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: screenshot aur ek CSV (3 minute)

1. Sales → Incentive (₹) kholo, mahina **September 2026**, **RSO** tab. Upar ke "Total incentive" ka screenshot le lo.
2. Usi September RSO tab par **"Download CSV"** dabao aur file sambhal kar rakh lo (naam badal do, jaise `sep-pehle-3.csv`). Step 8 mein isse milana hai.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ke "Round 3" mein "TAYAAR" likha ho.

> File list 22-Oct, 16:03 IST par `git status --short` se milayi gayi: is kaam ki 6 badli code/test files (sab `web` mein; `RsoIncentivePayout.jsx` mein sirf comment badle, page waisa hi hai) aur 4 docs (3 badli, 1 nayi), bas. `backend` ki koi file nahi badli. `.mcp.json` is kaam ka hissa nahi hai.

Laptop par `.mcp.json` bhi badli hui dikhti hai. Wo is kaam ka hissa nahi hai, isliye is baar `git add -A` **nahi**: sirf is kaam ki files jodi jaati hain.
```
git add docs/deploy/PUBLISH_STEPS_2026-10-22c.md docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md docs/implementation/OWNER_DECISIONS_2026-09-14.md docs/implementation/RELEASE_NOTES_2026-10.md web/src/pages/targets/RsoIncentivePayout.jsx web/src/pages/targets/payoutWorkbook.js web/src/utils/xlsxWriter.js web/test/payout-excel-what-if.browser.mjs web/test/payout-workbook.test.mjs web/test/xlsx-writer.test.mjs
```
```
git commit -m "Incentive (₹) Excel: one sheet per head, column-wise (owner 22-Oct-2026, 14:55–15:00): Diamond, Antique - PJWS, Kitty, Collection, Kitty on bill and Scoring (staff: Sale, Diamond, Antique - PJWS, Kitty), one row per person (Kitty on bill one per bill) with target, achieved, ach %, condition, slab now, pay and incentive, then every slab on today's value, each condition met and the next slab; Details and Slab table removed; header row and Emp Code, Name, Showroom frozen; payouts, the page, the server and the CSV unchanged" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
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
- pehli line mein `5211545` ho (22-Oct dopahar ka publish, "Incentive (₹) what-if made simple ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho.

**Agar pehli line mein `5211545` nahi hai:**
- **`c618359` hai:** matlab dopahar wala publish ([PUBLISH_STEPS_2026-10-22b.md](PUBLISH_STEPS_2026-10-22b.md)) server par nahi hua. Koi baat nahi: wo bhi sirf code tha. Isi file ke steps aage chalao: Step 3 ka pull dono kaam saath le aayega, aur Step 7 ka restart us kaam ka server wala hissa chalu kar dega. Phir isi file ke Step 8 ke saath us file ki jaanch bhi karna: uska Step 8 (September row mein na table na box, `grep "what-if"`) aur uska "Publish ke baad" (page par slab table, Kitty P3 table, "What you could get" box). **Bas Excel ki sheets is file ke hisaab se dekhna:** us file ki "Details" aur "Slab table" ab nahi milengi, ye publish unhe hata deta hai.
- **`76e8d18`, `b4a6a69` ya `cd23813` hai:** pichhle code wale publish bhi nahi hue. Sab sirf code the, isliye isi file ke steps aage chalao. Baad mein [PUBLISH_STEPS_2026-10-22b.md](PUBLISH_STEPS_2026-10-22b.md) ke Step 0 mein us commit ke liye jo likha hai, wo jaanch bhi dekh lena.
- **`a1af44c` hai:** matlab 16-Oct ka pehla publish bhi nahi hua. Yahan ruk jao. Pehle [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ka "Server par" wala hissa poora karo: usmein backup (Step 2) aur migration (Step 5) hain. Us file ka Step 3 wala pull ye naya kaam bhi saath le aayega. Phir yahan Step 8 se check karna.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein is kaam ka commit aaye: `Incentive (₹) Excel: one sheet per head, column-wise (owner 22-Oct-2026, 14:55–15:00): ...` (hash wahi jo laptop par commit ke baad `git log --oneline -1` dikhaye). Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

Is baar `npm run migrate` **mat chalao**: koi migration nahi hai.

### Step 6: naya web app banana (build)
```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```
**Theek hai agar:** `✓ built in ...` aaye, aur aakhir mein `dist-new/index.html` likha aaye. Chalta hua `dist` tab tak nahi chhua jata.

### Step 7: naya web lagana aur restart (5–10 second)
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```
**Theek hai agar:** `Sirf purane dist me: kuch nahi` aaye, pm2 mein `sunaar-erp-api` `online` dikhe, aur logs mein baar-baar koi error na ho. Restart sirf `sunaar-erp-api` ka hota hai; `sunaar-api` aur `anvatrix-backend` alag app hain, unhe kabhi restart nahi karna.

### Step 8: app check karna (September: beeta mahina)
- Browser mein app ka page ek baar **refresh** karo. Home aur Sales Dashboard pehle jaise khulen.
- Sales → Incentive (₹) → **September 2026** → RSO tab: "Total incentive" publish se pehle wale screenshot jaisa ho.
- Wahin **"Download CSV"** dabao aur nayi file ko `sep-pehle-3.csv` ke saath Excel mein kholo: **wahi columns, usi kram mein, wahi number**. Sirf "Computed …" wali line ka time alag ho sakta hai.
- **"Download Excel"** dabao: file `incentive-rso-2026-09.xlsx`. Excel mein kholo:
  - koi "We found a problem with some content" / repair wala message **na** aaye;
  - neeche sheet: **Report info, Payout**, phir September ke heads ki sheet (jaise **Diamond, Antique - PJWS, Kitty**; jo head September mein the), aur aakhir mein **What you could get**. **"Details" aur "Slab table" nahi honi chahiye;**
  - **Payout** sheet ke number `sep-pehle-3.csv` jaise hon;
  - **Diamond** sheet ka "Diamond incentive (₹)" column Payout sheet ke Diamond column jaisa ho (har RSO);
  - head sheets mein upar ek line "This month is over, so there are no possibility columns.", aur "At …" / "Next slab" wale column na hon;
  - "What you could get" mein ek hi line: "This month is over, so there is nothing more to reach."

**Ruk jao aur screenshot bhejo agar:**
- September ka total screenshot se alag aaye;
- nayi CSV ke columns ya number `sep-pehle-3.csv` se alag hon;
- Excel file na khule, ya repair ka message aaye, ya "Details" / "Slab table" abhi bhi dikhe (page refresh karke dobara download karo).

## Publish ke baad: October ki ek RSO row se Excel milana

**Sales → Incentive (₹) → October 2026 → RSO tab.** Aisa RSO kholo jiski Diamond line ke neeche "Store sale was below 80% → slab down" jaisa note ho. Phir **"Download Excel"** dabao (`incentive-rso-2026-10.xlsx`).

1. **Sheets:** Report info, Payout, Diamond, Antique - PJWS, Kitty, (Collection, agar October mein hai), Kitty on bill, (Scoring, agar October scored hai), What you could get. "Details" aur "Slab table" nahi.
2. **Diamond sheet mein us RSO ki row, page se milao:**
   - Showroom Diamond sale, Showroom total sale, Showroom share %, Own sale = page ki line "showroom share …% (Diamond ₹… of total sale ₹…) · own sale ₹…";
   - Condition = "Store sale below 80% → 1 slab down"; Slab now = page ka "You get 0.25% now";
   - "Diamond incentive (₹)" = page par Diamond ki rakam = Payout sheet ka Diamond;
   - "At 0.2% (₹)", "At 0.25% (₹)" … = page ki slab table ka "On this sale" column, line by line;
   - "Next slab: sell more (₹)", "Next slab: paid at", "Next slab: you get (₹)" = page ki line "Next slab: sell ₹… more Diamond → Diamond pays ₹… at 0.3% (…)".
3. **Kitty sheet mein wahi RSO:**
   - P1, P2, P3 ke Target, New Value, Final Value, Slab, Pays = page ki P1 / P2 / P3 lines;
   - "Kitty incentive (₹)" = page par Kitty ki rakam = Payout sheet ka Kitty;
   - "P3 next slab: add Kitty (₹)" aur "P3 next slab: you get (₹)" = page ki P3 table mein pehli "Add more Kitty / Then P3 pays" wali line;
   - P1 aur P2 (beet chuki) ke liye koi possibility column nahi.
4. **Kitty on bill sheet:** us RSO ke bill = page par uski "Bill-wise list" ke bill, har bill ki ek row.
5. **What you could get** pehle jaisi: "Now (₹)" = Payout sheet ka total (poore rupaye mein).
6. **"Download CSV"** bhi dabao: wahi columns, usi kram mein, jaise aaj subah ki October CSV mein the (number din bhar badalte hain, columns nahi).
7. **Showroom Manager** tab par bhi "Download Excel": sheet Sale, Diamond, Antique - PJWS, Kitty (aur Scoring agar scored).

**RSO ke login se:** kisi ek RSO se kaho ki apne login se October ki "Download Excel" kare (ya file bheje). Har sheet mein **sirf uski apni row** ho (Kitty on bill mein sirf uske bill).

**Ruk jao aur screenshot bhejo agar:**
- sheet ka koi figure page se na mile (us row ka page aur Excel dono ka screenshot bhejo, kuch mat badlo);
- kisi head sheet ka incentive Payout sheet se alag ho;
- RSO ke login ki Excel mein kisi aur ki row ho.

## Purana khula page

- **Incentive (₹) ka jo page publish se pehle khula tha**, wo "Download Excel" par purani sheet ("Details", "Slab table") de sakta hai, ya file bane hi nahi. Page refresh karo.
- **Phone ki app (Android):** alag se install ki hui app mein nayi Excel tab tak nahi aayegi jab tak nayi app (APK) install nahi hoti. Rakam sahi hai. Browser se kholne par ye dikkat nahi hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai.

**Is publish ki ek khaas baat:** sirf web ka Excel wala code badla, server aur database nahi. `5211545` par wapas jaane se (ya `web/dist-old` lagane se) "Details" aur "Slab table" wali Excel laut aayegi; page, payout aur "Download CSV" waise hi rahenge, kyunki ye kaam unhe badalta hi nahi. Ye code padh kar likha hai, chala kar nahi dekha gaya.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: September RSO total ka screenshot aur `sep-pehle-3.csv` | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 3 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 (September: total same, CSV same, Excel bina repair, nayi sheets, "Details" / "Slab table" nahi, "This month is over …") | | abhi baaki | |
| October ki ek RSO row: Diamond aur Kitty sheet page se mile, Kitty on bill, CSV ke columns same | | abhi baaki | |
| RSO ke login se apni Excel dekhi | | abhi baaki | |
