# Publish karne ke steps: 16-Oct-2026 (doosra publish)

Aaj subah ka publish (commit `cd23813`: Kitty ka "carry" option aur Undo finalize) server par ho chuka hai, aur October 2026 us option par Save hai. Is publish mein usi option ki **do baatein** hain. Dono aapke aaj subah ke message se hain.

### A. Aakhri cycle ka negative ab kat-ta hai

Aapne October ke card par "Deduct % of negative 10%" dekha aur likha: **"last wale mese cut hoga he"**, **"last wale me to cut krna he hame"**, aur us 10% ki taraf dikha kar **"yaha jitna likha ho utna samje"**, **"% cut hona chaiye"**. Sawal ke jawab mein aapne chuna: **"Final Value par: −₹900"**.

1. **P1 aur P2 (aakhri se pehle ke cycle): pehle jaisa.** Final Value negative ho to ₹0, **koi cut nahi**, aur wo negative agle cycle mein "Old Cycle Premature" ban kar ghatta hai.
2. **Aakhri cycle (P3): Final Value negative ho to cut = Final Value × "Deduct % of negative"** (October mein abhi 10%). Cut poori Final Value par hai, pichhle cycle se aaya negative bhi usmein shamil hai.
3. **Aapka example (10%):**

   | Cycle | New Value | Old Cycle Premature | PreMature | Final Value | Rakam |
   |---|---|---|---|---|---|
   | 1–10 | ₹10,000 | ₹0 | ₹12,000 | −₹2,000 | ₹0, P2 mein gaya |
   | 11–20 | ₹12,000 | −₹2,000 | ₹16,000 | −₹6,000 | ₹0, P3 mein gaya |
   | 21–31 | ₹2,000 | −₹6,000 | ₹5,000 | −₹9,000 | cut 10% = **−₹900** |

   Kitty = **−₹900**. P3 ke apne −3,000 par sirf −₹300 nahi, aur "koi cut nahi" bhi nahi.
4. **% wahi jo field mein likha hai:** 10 likha hai to 10%, 12.5 likha hai to 12.5%, 0 likha hai to koi cut nahi.
5. **Aakhri cycle 0 ya plus mein ho to koi cut nahi.** Aapka Table 2 ab bhi **₹120** hai.
6. **Kitty ki rakam minus mein ja sakti hai** (jaise "Fixed %" par pehle se jaati thi). RSO ka total minus ho to wo poora wapas liya jata hai; scorecard ka % use chhota nahi karta.
7. **Agla mahina 0 se shuru hota hai.** Aakhri cycle ka negative agle mahine mein nahi jaata, pehle jaisa.
8. **Kitty periods 1 ho** (ya Kitty line ke neeche "Period data is syncing ..." likha ho), to poora mahina ek hi cycle hai, aur wahi aakhri cycle hai: negative mahina "Deduct %" par katta hai, bilkul "Fixed %" jaisa.

### B. Jo cycle shuru nahi hui, wo na dikhti hai na banti hai

Aapne likha: **"ek baat or jab tak cyce start na ho tab tak prematur value us cycle me mt dikana na he uski clauclation . esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho"**.

1. **Cycle apni pehli tareekh ko shuru hoti hai** (India ka time, raat 12 baje se). October mein: P1 1 Oct, P2 11 Oct, P3 21 Oct.
2. **Shuru hone se pehle** us cycle mein pichhla negative nahi aata, koi Final Value nahi, koi cut nahi. Screen par sirf: **"P3 · 21–31 Oct · target ₹40,000 · starts 21 Oct"**, aur daayin taraf **"—"**.
3. **Pichhli cycle ki line waisi hi rehti hai:** jaise "P2 ... Final Value −₹1,000 → carried to P3". Ye sahi hai: negative P3 mein hi jayega, par 21 tareekh se.
4. **Kitty ki rakam sirf shuru ho chuki cycle ko ginti hai.** Aaj 16-Oct ko P3 ka koi cut nahi lag sakta.
5. **Pehli tareekh aate hi carry turant lagta hai**, chahe us cycle mein abhi koi business na ho: 21 Oct se P2 ka −1,000 P3 ka "Old Cycle Premature" banta hai, aur P3 aakhri cycle hai, isliye 10% cut (−₹100) bhi turant dikhta hai. P3 ka business aane par ye badalta jayega.
6. **Purane mahine** (jinki saari cycle beet chuki hain) pehle jaise hi bante hain.

### Screen ke shabd

- Option ka naam ab **"Carry to next cycle, cut on last"** hai (pehle "No cut, carry to next cycle"). Ye wahi option hai, sirf naam badla, kyunki ab "No cut" sahi nahi tha.
- Set RSO Incentive par "Negative cut" ka tile ab Save hua % dikhata hai (jaise **"10%"**) aur neeche **"Last cycle only"**. "Deduct % of negative" ke neeche likha hai: **"Cut on the last cycle's negative Final Value"**.
- Incentive (₹) par kata hua aakhri cycle: **"… · Final Value −₹9,000 → cut −₹900 @10% (last cycle)"**, daayin taraf **−₹900**. Kitty ki line mein upar **"pay ₹0 − cut ₹900"** jaisa likha aata hai.

### Kya apne aap badalta hai, database, jaanch

**Is publish ke baad kuch bhi Save nahi karna hai.** October aaj subah hi is option par Save ho chuka hai, isliye publish hote hi October ka live hisaab naye niyam se banta hai: aaj P3 "starts 21 Oct" dikhayega, aur 21 Oct se negative P3 par October ka "Deduct %" (abhi 10%) katega. November aur aage ke mahine, jab tak unka apna plan Save nahi hota, October ka plan follow karte hain, isliye un par bhi yahi niyam. "Fixed %" ya "Previous period's slab %" wale mahine (jaise July, August, September) nahi badalte.

**Jo mahina Finalize ho chuka hai**, uska saved hisaab (snapshot) nahi badalta. Agar October ka RSO tab pehle se Finalize hai, to naya niyam "View live" mein turant dikhega, aur saved hisaab mein tabhi aayega jab "Re-finalize" dabaya jaye, ya Super admin "Undo finalize" kare. **October ka RSO Finalize mahina poora hone ke baad hi karna** (1 Nov ya baad): 21 Oct se pehle ka Finalize P3 ko "not started" hi save kar dega.

**Is baar database ka koi badlav nahi hai**, isliye backup aur migration ki zaroorat nahi. Code mein dekha gaya hai: `backend/db/migrate.js`, `backend/db/targets-schema.sql` aur `backend/db/migrations/2026_10_16_kitty_carry_next_period.sql` mein sirf comment (samjhane wali line) badli hain; comment hata kar teeno file `cd23813` jaisi hi hain. Koi nayi migration file nahi, migration ki ginti 45 hi hai, koi nayi table ya column nahi. Option wahi Save value hai (`carry_next_period`), aur cut wahi "Deduct % of negative" padhta hai jo October mein pehle se Save hai. Isliye Step 2 (backup), Step 4, Step 5 (migration) aur Step 9 (purana backup hatana) is baar nahi hain: aaj subah wala `erp-backup-2026-10-16.dump` hi disk par rehta hai. Web (screen) aur backend (Kitty ka hisaab) dono badle hain, isliye Step 6 (build) aur Step 7 (restart) zaroori hain. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai, aapke dono example (−9,000 → −₹900, aur 11–20 ka −1,000 16-Oct aur 21-Oct ko) usmein hain. Server ke test, web ke test, build, aur browser mein Set RSO Incentive aur Incentive (₹) computer aur phone ki chaudai par. Database wale test laptop ke andar PGlite par chale. Asli data par kuch bhi nahi jaancha gaya. Asli data par pehli jaanch aap neeche "Aaj (16-Oct) ek RSO ko check karna" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: do screenshot (2 minute)

1. Sales → Incentive (₹) kholo, mahina **September 2026** chuno, aur upar ke "Total incentive" ka screenshot le lo. Agar "View live" button dikhe to use dabao aur us total ka bhi screenshot le lo. Step 8 mein yahi dobara dekhna hai.
2. Mahina **October 2026** chuno, RSO tab par kisi ek RSO ki row kholo jiski Kitty ki P2 line "→ carried to P3" kehti ho (yaani P2 abhi negative hai), aur uski teeno cycle line ka screenshot le lo. Abhi (purane code par) P3 mein wahi negative "Old Cycle Premature" ban kar dikhta hai aur line "→ not carried (month ends)" kehti hai. Publish ke baad yahi RSO dekhna hai. Aisa koi RSO na mile to kisi bhi RSO ka screenshot le lo.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/RSO_KITTY_CARRY_PROGRESS.md` mein "TAYAAR" likha ho.

```
git add -A
```
```
git commit -m "RSO Kitty carry: the last cycle's negative Final Value is cut at the Deduct % (option renamed Carry to next cycle, cut on last); a cycle that has not started (IST) is not shown or computed" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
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
- pehli line mein `cd23813` ho (aaj subah ka "RSO Kitty: negative cut basis No cut, carry to next cycle ...; Super admin Undo finalize ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho.

**Agar pehli line mein `cd23813` nahi hai:**
- **`a1af44c` hai** (10-Oct ka teesra publish): matlab aaj subah ka publish server par nahi hua. Yahan ruk jao. Pehle [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ka "Server par" wala hissa poora karo: usmein backup (Step 2) aur migration (Step 5) hain, aur wo is publish ke liye bhi zaroori hain. Us file ka Step 3 wala pull ye naya kaam bhi saath le aayega, isliye wahan aakhri line mein "RSO Kitty carry: the last cycle's negative Final Value is cut ..." dikhega; ye theek hai. Us file ke "Publish ke baad" mein option ka naam ab "Carry to next cycle, cut on last" hoga (wahan "No cut, carry to next cycle" likha hai), aur "Deduct % of negative" ka hint "Cut on the last cycle's negative Final Value". Phir yahan Step 8 se check karna.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "RSO Kitty carry: the last cycle's negative Final Value is cut at the Deduct % ..." aaye. Agar laptop par commit aapne kisi aur naam se kiya tha, to yahan wahi naam dikhega; ye bhi theek hai. Purana commit (`cd23813`) `~/erp-prev-commit.txt` mein save ho jata hai.

Is baar `npm run migrate` **mat chalao**: koi migration nahi hai (upar "Is baar database ka koi badlav nahi hai" dekho).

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
- Browser mein app ka page ek baar refresh karo. Home aur Sales Dashboard pehle jaise khulen.
- **Set Targets → Set RSO Incentive** kholo aur mahina **October 2026** chuno. **Edit mat dabao**, sirf dekho. "Kitty — negative cut & periods" card mein:
  - "Negative cut basis": **Carry to next cycle, cut on last**. (Subah yahi option "No cut, carry to next cycle" naam se Save hua tha; Save value wahi hai, sirf naam naya hai. Save nahi karna.)
  - "Deduct % of negative": wahi % jo Save hai (jaise **10%**). Yahi aakhri cycle ke cut ka % hai.
  - upar ki patti mein "Negative cut" ke tile par wahi % (jaise **10%**) aur neeche **"Last cycle only"**.
  - "How negative cuts and periods work" par click karo: usmein ek hissa "Carry to next cycle, cut on last = a cycle before the last whose Final Value ..." se shuru hota hai, aur usmein "→ cut 10% of ₹9,000 = −₹900" wala example hai. Ye naye version ki pehchaan hai.
- Sales → Incentive (₹) → **September 2026** kholo aur publish se pehle wale screenshot se milao: "Total incentive" wahi ho, aur "View live" dabane par bhi wahi.
- Sales → Incentive (₹) → **October 2026** → RSO tab pehle ki tarah khule. Neeche "Aaj (16-Oct) ek RSO ko check karna" wala check karo.

**Ruk jao aur screenshot bhejo agar:**
- September ka total screenshot se alag aaye;
- October ka "Negative cut basis" "Fixed % (below)" ya "Previous period's slab %" dikhe: matlab October is option par Save hi nahi hai. Tab October ki live Kitty pehle jaisi (har negative cycle par cut) chalegi, aur ye publish uska hisaab nahi badlega. Option chunna aapka kaam hai: chahiye to Edit → "Negative cut basis" = "Carry to next cycle, cut on last" → Save incentive (poore steps [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ke "Publish ke baad, kaam 2" mein, naya naam ke saath);
- "How negative cuts and periods work" mein naya hissa na dikhe (page refresh karke bhi).

## Publish ke baad: kuch Save nahi karna

October is option par pehle se Save hai, isliye **koi Save, koi Edit, koi Re-finalize zaroori nahi**. Naya hisaab live figures mein turant lagta hai.

- **"Deduct % of negative" mat badlo**, jab tak aapko aakhri cycle ka cut % hi nahi badalna. Jo likha hai wahi katega (10 = 10%). Badalna ho to aam tareeke se Edit → % badlo → Save incentive.
- **October ka RSO tab Finalize mat karo** jab tak mahina poora na ho (1 Nov ya baad). 21 Oct se pehle ka Finalize P3 ko "not started" hi save karega, aur mahine ke beech ka Finalize adhoore figures save karta hai.
- Agar October ka RSO tab pehle se **"✓ Finalized"** hai, to page saved hisaab dikhata hai: usmein na P3 ka "starts 21 Oct" hoga, na aakhri cycle ka cut. Naya hisaab "View live" (Admin, Super admin) mein dikhega. Saved hisaab ko naya karna ho to "Re-finalize" (mahina poora hone ke baad), ya Super admin "Undo finalize" kar sakta hai (subah wale publish ka kaam 1 jaisa, RSO tab par), taaki October ka RSO hisaab sab ke liye live ho jaye.

## Aaj (16-Oct) ek RSO ko check karna: P2 aur P3

**Sales → Incentive (₹) → October 2026 → RSO tab** kholo. Wahi RSO kholo jiska screenshot publish se pehle liya tha. **"Kitty"** ki line ke neeche teen cycle line hain: bayein taraf cycle (P1, P2, P3 aur tareekh), beech mein figures, daayin taraf us cycle ki rakam.

Aaj 16-Oct hai: P1 (1–10) poora ho chuka hai, **P2 (11–20) chal raha hai**, aur **P3 (21–31) abhi shuru nahi hua**. Aapke example jaisa RSO (P1 se ₹300 bana, P2 abhi −1,000 par) screen par aisa dikhega:

| Bayein | Beech mein | Daayin |
|---|---|---|
| P1 · 1–10 Oct | target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature ₹0 · PreMature ₹2,000 · Final Value ₹10,000 → slab 3% | ₹300 |
| P2 · 11–20 Oct | target ₹40,000 · New Value ₹5,000 (12.5%) · Old Cycle Premature ₹0 · PreMature ₹6,000 · Final Value −₹1,000 → carried to P3 | ₹0 |
| P3 · 21–31 Oct | target ₹40,000 · starts 21 Oct | — |

Aur Kitty ki line ke daayin taraf **₹300**, aur Kitty ki line par kahin "cut" nahi likha. Ek RSO ke asli figures (target bhi) uske apne honge.

**Kya dekhna hai:**
- **P3 ki line mein sirf "target ₹… · starts 21 Oct" ho**, aur daayin taraf "—". Usmein "New Value", "Old Cycle Premature", "PreMature", "Final Value", "cut" ya koi minus wali rakam **na ho**. Publish se pehle wale screenshot mein yahi P3 "Old Cycle Premature −₹…" aur "→ not carried (month ends)" dikhata tha; ab wo nahi hona chahiye. Yahi aapka 09:45 wala niyam hai.
- **P2 ki line "→ carried to P3" kahe** (agar P2 negative hai). Ye sahi hai: ye bata rahi hai ki negative kahan jayega. P2 abhi chal raha hai, isliye uske figures roz badlenge; 20 tareekh tak P2 plus mein bhi aa sakta hai, tab line "→ slab …%" kahegi.
- **Kitty ki rakam = P1 ki rakam + P2 ki rakam.** P3 abhi gini nahi jaati, isliye aaj kisi RSO ki Kitty par aakhri cycle ka cut nahi hoga.
- **Calculator se (P1 aur P2):** Final Value = New Value − PreMature + Old Cycle Premature. P1 mein Old Cycle Premature hamesha ₹0. Final Value 0 ya plus ho to rakam = Final Value × slab %; minus ho to ₹0.
- Kitty ki line ke upar "target … · achieved … · net …" mein poore mahine ka jod hai, pehle jaisa.

**21 Oct se kya dikhega** (raat 12 baje, India time se): P3 shuru ho jayega, aur turant:

| Bayein | Beech mein | Daayin |
|---|---|---|
| P3 · 21–31 Oct | target ₹40,000 · New Value ₹0 (0%) · Old Cycle Premature −₹1,000 · PreMature ₹0 · Final Value −₹1,000 → cut −₹100 @10% (last cycle) | −₹100 |

Kitty ki line mein "pay ₹300 − cut ₹100", aur rakam **₹200**. (Ye us example ke liye hai jisme P2 −1,000 par khatam hua.) P3 ka business aane par P3 ki Final Value badlegi: plus mein aa gayi to "→ slab …%" aur koi cut nahi; minus mein rahi to cut = Final Value (minus hata kar) × 10%. Mahina khatam hone par jo P3 ki Final Value hogi, cut usi par hai, jaise aapke example mein −9,000 → −₹900.

**Agar kuch alag dikhe:**
- **Aaj P3 mein abhi bhi "Old Cycle Premature" ya "not carried (month ends)" dikhe:** page refresh karo. Phir bhi dikhe to dekho ki upar "✓ Finalized" to nahi likha (tab ye saved hisaab hai, upar "Publish ke baad" dekho). Nahi likha, to kuch mat badlo: us RSO ki row ka screenshot bhejo.
- **Kitty ki line mein cycle (P1, P2, P3) nahi dikh rahe:** "Kitty periods" 1 hai, ya line ke neeche "Period data is syncing — showing the monthly figure for now ..." likha hai. Tab poora mahina ek cycle maana jata hai, aur negative mahina "Deduct %" par turant katta hai ("Fixed %" jaisa). Syncing wala agle sync (lagbhag 10 minute) par apne aap cycle wala ho jata hai. Agar baar-baar yahi dikhe to screenshot bhejo.
- **Koi aur farak** (rakam calculator se na mile): kuch mat badlo. Us RSO ki row ka screenshot (Kitty ki teeno cycle line ke saath) aur sheet ki wahi line bhejo.

**"Download CSV":** Kitty ka column Kitty ki kul rakam dikhata hai (aaj ke example mein 300; aapke −9,000 example mein −900). Cut ka alag column nahi hai.

## Purana khula page

- **Incentive (₹):** jo page publish se pehle khula tha, wo naye figures ko purane shabdon mein dikhata hai: kata hua aakhri cycle "→ not carried (month ends)" kehta hai (rakam sahi hoti hai), aur shuru na hui cycle mein "Final Value not reported". Page refresh karo.
- **Set RSO Incentive:** purana page subah wala naam ("No cut, carry to next cycle"), hint aur tile dikhata hai jab tak refresh na karo. Usse Save karna kaam karta hai (wo is option ko jaanta hai), aur hisaab server par naye niyam se hi banta hai. Phir bhi refresh kar lo.
- **Phone ki app (Android):** alag se install ki hui app mein purani screen tab tak rahegi jab tak nayi app (APK) install nahi hoti. Rakam sahi hai, sirf shabd purane hain. Browser se kholne par ye dikkat nahi hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai (Step 7 ke baad usmein aaj subah wala web hai).

**Is publish ki ek khaas baat:** wapas `cd23813` (aaj subah wala code) par jaane par subah wala niyam turant lautta hai: aakhri cycle ka koi cut nahi, aur shuru na hui cycle (P3) mein pichhla negative phir dikhne lagta hai. Database mein kuch nahi badla tha, isliye wapas jaane mein migration ya koi Save nahi chahiye, aur aage dobara is code par aane mein bhi nahi. Ye code padh kar likha hai, chala kar nahi dekha gaya.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: September aur October RSO ke screenshot | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 3 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 | | abhi baaki | |
| Aaj (16-Oct): ek RSO ka P2 / P3 check | | abhi baaki | |
| 21-Oct: wahi RSO ka P3 (carry aur cut) dobara dekha | | abhi baaki | |
