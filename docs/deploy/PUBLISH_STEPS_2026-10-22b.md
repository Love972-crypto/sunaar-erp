# Publish karne ke steps: 22-Oct-2026, doosra publish (Incentive (₹): "agar ye karoge to itna milega" ab saral)

Ye kaam aapke aaj (22-Oct) dopahar ke message se hai. Subah wala kaam (Download Excel aur what-if) aapne `c618359` mein commit aur push kar diya tha. Uske baad:

- **13:05:** **"BHAI EXCEL WALI REPORT OR UI SAMJHNA BHUT HE NUSHKIL HO EK 10TH CLASS KA BACHA BHI SAMJH JAYE ESA BNAO"**
- **13:15:** bhasha: **Simple English** (Diamond ka saral design dekh kar).
- **13:25:** **"kitty wala bhi dikhao"**
- **13:35:** Kitty ke liye **ek table** wala design, **"but agar cycle nikl gya to usko mt cherdo"**
- **13:37:** **"curnet opporchunaty ke base pr"**

### A. Screen par: row kholo (sirf chalte mahine mein)

1. **Har slab wale head ke neeche** (Diamond, Antique, Collection, ek cycle wali Kitty; staff tab par Sale, Diamond, Antique, Kitty), head ki aaj wali lines ke theek neeche:
```
Your Diamond sale: ₹5,43,017
You get 0.25% now (store sale below 80%, so 1 slab down)
  Slab     On this sale
  0.2%     ₹1,086
  0.25%    ₹1,358   ← you get this now
  0.3%     ₹1,629   ← if store sale reaches 80%
  0.35%    ₹1,901   (top slab)
Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)
```
   Har rakam = us slab ka rate × aaj ki value. Top slab par aakhri line "You are on the top slab." hoti hai. Head ki purani lines bilkul waisi hi hain.
2. **Kitty ki cycles:** P1 / P2 / P3 wali lines waisi hi. **Sirf chal rahi cycle ki table** (Slab, On this Kitty, Add more Kitty, Then P3 pays). Beeti cycle ki koi table nahi, sirf ek line: "P1 and P2 are over, so they stay as they are." Shuru na hui cycle: "P3 starts 21 Oct.". Agar koi mahine wali condition (jaise collection 75%) beeti cycles ko bhi upar le ja sakti hai, to likha aata hai: "P1 and P2 are over, so more Kitty does not change them." aur "If collection reaches 75%, P1 and P2 also go up." (payout ka niyam ye condition poore mahine par dekhta hai, isliye ye sach hai).
3. **Heads ke baad ek box, "What you could get":** Now, har condition ki line ("If store sale reaches 80% ₹39,212 (+₹3,141)" aur neeche "MMK needs ₹99,55,570 more sale."), "If both are met", "If every head reaches its top slab", scoring ke upar wale tier, "Top slab everywhere + best score". Neeche ek note: "Figures use today's sales. Special tags and Kitty on bill are paid as shown."
4. **"If every head reaches its top slab"** mein beeti cycle ko nahi chhuaa jata: wo apne pahunche hue slab par rehti hai. Sirf chal rahi cycle aur mahine wale heads top slab par jaate hain.
5. **Hat gaya:** condition ke note ke neeche wali "If store sale had reached 80%: …" line, "Slab ladder" button aur uski badi table, aur "If conditions met" card.

### B. Download Excel: 5 sheet

1. **Report info**, 2. **Payout** (bilkul CSV jaisa), 3. **Details** (subah jaisi, bas "If … had reached" lines nahi), 4. **What you could get** (har bande ki ek row: Now aur box ki har line ka ek column, poore rupaye), 5. **Slab table** (har head ka har slab; Kitty mein sirf chal rahi cycle). Upar note aur "As of 22 Oct 2026".

### C. Beeta mahina: kuch nahi

**"curnet opporchunaty ke base pr":** ye sab sirf chalte mahine mein dikhta hai. September jaise beete mahine mein na table, na box (View live mein bhi nahi). Excel ki aakhri do sheet mein ek line: "This month is over, so there is nothing more to reach."

### Kya apne aap badalta hai, database, jaanch

**Payout ek rupaya bhi nahi badalta, "Download CSV" wahi file.** Kaun dekhega, wo subah jaisa hi: jo row dekh sakta hai.

**Is baar database ka koi badlav nahi hai:** koi migration nahi, koi nayi table ya column nahi, kuch Save nahi karna. Is kaam mein `backend/db` ki koi file nahi badli aur koi `package.json` nahi badla. Isliye backup (Step 2), migration (Step 4, 5) aur purana backup hatana (Step 9) is baar nahi hain. Web (screen) aur backend dono badle hain, isliye Step 6 (build) aur Step 7 (restart) zaroori hain. Koi naya package nahi, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** laptop par nakli data par (22-Oct, dopahar):

- Server ke what-if aur payout wale test: `incentiveWhatIf` 29/29, `otherStaffRole` 13/13, `rsoIncentiveMath` 58 pass (28 database wale skip, local database nahi). 0 fail.
- Payout purane code (`b4a6a69`, what-if se pehle) jaisa hi, paise tak.
- Top slab aur best score wale figure asli engine se dobara nikaal kar milaye: 9 haath se bane case aur 150 Kitty cycle wale case, sab paise tak same.
- Web ke test 1022/1022, build theek. CSV 10 tarah ke mahine par purane code ki CSV se byte-by-byte same.

Do reviewers ne jaancha; galtiyan theek ki gayin (OWNER_DECISIONS batch 33 mein list). Browser wali jaanch, aapke laptop ke Excel mein file kholna aur aakhri jaanch `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ke "Round 2" mein dekho. **Asli data par kuch bhi nahi jaancha gaya.** Asli data par pehli jaanch aap neeche "Publish ke baad" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: screenshot aur ek CSV (3 minute)

1. Sales → Incentive (₹) kholo, mahina **September 2026**, **RSO** tab. Upar ke "Total incentive" ka screenshot le lo. Agar "View live" button dikhe to use dabao aur us total ka bhi screenshot le lo.
2. Usi September RSO tab par **"Download CSV"** dabao aur file sambhal kar rakh lo (naam badal do, jaise `sep-pehle-2.csv`). Step 8 mein isse milana hai.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ke "Round 2" mein "TAYAAR" likha ho.

> File list 22-Oct, 14:38 IST par `git status --short` se milayi gayi: is kaam ki 7 badli code/test files aur 4 docs (3 badli, 1 nayi), bas. `.mcp.json` is kaam ka hissa nahi hai. `web/test/fixtures/payout-what-if-sample.json` is round mein nahi badli.

Laptop par `.mcp.json` bhi badli hui dikhti hai. Wo is kaam ka hissa nahi hai, isliye is baar `git add -A` **nahi**: sirf is kaam ki files jodi jaati hain.
```
git add backend/src/services/incentiveWhatIf.js backend/test/incentiveWhatIf.test.js docs/deploy/PUBLISH_STEPS_2026-10-22b.md docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md docs/implementation/OWNER_DECISIONS_2026-09-14.md docs/implementation/RELEASE_NOTES_2026-10.md web/src/anvatrix/targets-bridge.css web/src/pages/targets/RsoIncentivePayout.jsx web/src/pages/targets/payoutWorkbook.js web/test/payout-excel-what-if.browser.mjs web/test/payout-workbook.test.mjs
```
```
git commit -m "Incentive (₹) what-if made simple (owner 22-Oct-2026, 13:05–13:37): shown only while the month is running; under each slab-based head its value, the slab paid now and why, a two-column slab table with markers and one Next slab line; Kitty shows only the running cycle's table and leaves cycles that are over alone, top slab too; one What you could get box after the heads; Excel sheets What you could get and Slab table replace Slab ladder and If conditions met; payouts and the CSV unchanged" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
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
- pehli line mein `c618359` ho (22-Oct subah ka publish, "Incentive (₹): Download Excel beside Download CSV ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho.

**Agar pehli line mein `c618359` nahi hai:**
- **`76e8d18` hai:** matlab subah ka publish ([PUBLISH_STEPS_2026-10-22.md](PUBLISH_STEPS_2026-10-22.md)) server par nahi hua. Koi baat nahi: wo bhi sirf code tha. Isi file ke steps aage chalao: Step 3 ka pull dono kaam (subah wala aur ye) saath le aayega. Phir isi file ke Step 8 ke saath us file ki jaanch bhi karna: uska Step 8 (September total, CSV `sep-pehle` jaisi, `grep "what-if"`) aur "RSO ke login se" wali jaanch. **Bas Excel ki sheet ke naam aur October ki row is file ke hisaab se dekhna:** us file ke "Slab ladder", "If conditions met" aur "If store sale had reached 80%" ab nahi milenge, ye publish unhe hata deta hai.
- **`b4a6a69` ya `cd23813` hai:** pichhle code wale publish bhi nahi hue. Sab sirf code the, isliye isi file ke steps aage chalao. Baad mein [PUBLISH_STEPS_2026-10-22.md](PUBLISH_STEPS_2026-10-22.md) ke Step 0 mein us commit ke liye jo files likhi hain, unka Step 8 bhi dekh lena.
- **`a1af44c` hai:** matlab 16-Oct ka pehla publish bhi nahi hua. Yahan ruk jao. Pehle [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ka "Server par" wala hissa poora karo: usmein backup (Step 2) aur migration (Step 5) hain. Us file ka Step 3 wala pull ye naya kaam bhi saath le aayega. Phir yahan Step 8 se check karna.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein is kaam ka commit aaye: `Incentive (₹) what-if made simple (owner 22-Oct-2026, 13:05–13:37): ...` (hash wahi jo laptop par commit ke baad `git log --oneline -1` dikhaye). Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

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

### Step 8: app check karna (September: beeta mahina)
- Browser mein app ka page ek baar **refresh** karo. Home aur Sales Dashboard pehle jaise khulen.
- Sales → Incentive (₹) → **September 2026** → RSO tab: "Total incentive" publish se pehle wale screenshot jaisa ho, aur "View live" dabane par bhi wahi.
- Wahin **"Download CSV"** dabao aur nayi file ko `sep-pehle-2.csv` ke saath Excel mein kholo: **wahi columns, usi kram mein, wahi number**. Sirf "Computed …" wali line ka time alag ho sakta hai.
- **September ki koi row kholo:** head ki lines pehle jaisi; **na slab table, na "What you could get" box**, na "Slab ladder" (beeta mahina, kuch reach karne ko nahi bacha).
- **"Download Excel"** dabao: file `incentive-rso-2026-09.xlsx`. Excel mein kholo:
  - koi "We found a problem with some content" / repair wala message **na** aaye;
  - neeche **5 sheet**: Report info, Payout, Details, What you could get, Slab table;
  - **Payout** sheet ke number `sep-pehle-2.csv` jaise hon;
  - "What you could get" aur "Slab table" mein ek hi line: "This month is over, so there is nothing more to reach."
- Ek baar ye bhi chalao (sirf padhta hai, kuch nahi badalta):
```
pm2 logs sunaar-erp-api --lines 300 --nostream | grep "what-if"
```
  **Theek hai agar:** kuch na aaye. Agar "[what-if] … row(s) did not reproduce the payout exactly …" ya "[what-if] not worked out …" aaye, to payout phir bhi sahi hai (us row ka sirf what-if nahi dikhta), par wo line copy karke bhejo.

**Ruk jao aur screenshot bhejo agar:**
- September ka total screenshot se alag aaye;
- nayi CSV ke columns ya number `sep-pehle-2.csv` se alag hon;
- September ki row mein slab table ya box dikhe;
- Excel file na khule, ya repair ka message aaye, ya ye 5 sheet na hon.

## Publish ke baad: October ki ek RSO row dekhna

**Sales → Incentive (₹) → October 2026 → RSO tab.** Aisa RSO kholo jiski Diamond ya Antique line ke neeche "Store sale was below 80% → slab down" jaisa note ho.

1. **Diamond card mein saral table:** "Your Diamond sale: ₹…", "You get …% now (store sale below 80%, so 1 slab down)", phir **Slab / On this sale** ki table:
   - utni lines jitne October ke plan mein Diamond ke slab hain;
   - aaj wale slab par "← you get this now", condition poori hone wale slab par "← if store sale reaches 80%", sabse upar wale par "(top slab)";
   - **calculator se:** har rakam = upar wali sale × us slab ka rate (jaise ₹5,43,017 × 0.25% = ₹1,358).
2. **"Next slab" line:** "Next slab: sell ₹… more Diamond → Diamond pays ₹…" (slab down ho to aakhir mein "at 0.3% (store sale below 80%, so 1 slab down)" jaisa). Top slab wale RSO par "You are on the top slab."
3. **Kitty:** P1 / P2 / P3 ki lines pehle jaisi. Aaj P1 (1–10) aur P2 (11–20) beet chuke hain, isliye unki koi table nahi, sirf "P1 and P2 are over, …" wali line. **Sirf P3 (21–31 Oct, chal raha hai) ki table:** Slab, On this Kitty, Add more Kitty, Then P3 pays. Upar title "P3 · 21–31 Oct · running · Final Value so far ₹…".
4. **"What you could get" box** (heads ke baad, scoring se pehle): pehli line "Now" = us row ka total (poore rupaye). Har condition ki line ke saath "(+₹…)" aur neeche "… needs ₹… more …". Aakhir mein note "Figures use today's sales. Special tags and Kitty on bill are paid as shown." October scored ho to "If score reaches …% (payout …%)" wali lines bhi.
5. **Ab nahi dikhna chahiye:** "Slab ladder" button, condition ke note ke neeche "If store sale had reached 80%: …" line, aur "If conditions met" card.
6. **Showroom Manager** tab par ek row kholo: "Sale" ke neeche bhi table ("On the store's sale").
7. **October RSO tab par "Download Excel"**: 5 sheet (Report info, Payout, Details, What you could get, Slab table). "What you could get" mein har RSO ki ek row, "Now (₹)" = Payout sheet ka total (poore rupaye mein). "Slab table" mein Kitty ki sirf P3 wali lines.
8. **Phone par** (ya browser chhota karke) wahi row kholo: page side mein scroll na ho; Kitty ki P3 table har slab ki ek line ban jaati hai ("5% · ₹0 · add ₹20,500 → P3 pays ₹615").

October live hai, uski rakam din bhar sales aane se badalti rehti hai. Isliye "payout nahi badla" ka milan upar Step 8 mein September par kiya gaya hai.

**RSO ke login se:** kisi ek RSO se kaho ki apne login se Sales → Incentive (₹) → October kholke dikhaye (ya uske phone ka screenshot bhejo). Usmein **sirf uski apni row** ho, aur row kholne par uski slab table aur "What you could get" box.

**Ruk jao aur screenshot bhejo agar:**
- RSO ke login mein kisi aur ki row ya kisi aur ki table dikhe;
- table ki koi rakam calculator se na mile (us row ka screenshot bhejo, kuch mat badlo);
- beeti cycle (P1 / P2) ki table dikhe, ya "Slab ladder" / "If conditions met" abhi bhi dikhe (page refresh karke dekho);
- kuch rows mein table ho aur kisi ek mein bilkul na ho (upar Step 8 wali `grep "what-if"` bhi chalao aur dono bhejo).

## Purana khula page

- **Incentive (₹) ka jo page publish se pehle khula tha**, usmein subah wala "Slab ladder" aur "If conditions met" dikhega (ya kuch nahi, agar subah wala publish bhi nahi hua tha). Page refresh karo.
- **Phone ki app (Android):** alag se install ki hui app mein naya design tab tak nahi aayega jab tak nayi app (APK) install nahi hoti. Rakam sahi hai. Browser se kholne par ye dikkat nahi hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai.

**Is publish ki ek khaas baat:** database mein kuch nahi badla, isliye wapas jaane mein migration nahi chahiye. `c618359` par wapas jaane se subah wala "Slab ladder" aur "If conditions met" laut aayega; payout aur "Download CSV" waise hi rahenge, kyunki dono kaam unhe badalte hi nahi. Ye code padh kar likha hai, chala kar nahi dekha gaya.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: September RSO total ka screenshot aur `sep-pehle-2.csv` | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 3 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 (September: total same, CSV same, row mein kuch naya nahi, Excel 5 sheet, "This month is over …", `grep "what-if"` khaali) | | abhi baaki | |
| October ki ek RSO row: slab table, Next slab, Kitty P3 table, What you could get box, Excel 5 sheet | | abhi baaki | |
| RSO ke login se apni row aur table dekhi | | abhi baaki | |
