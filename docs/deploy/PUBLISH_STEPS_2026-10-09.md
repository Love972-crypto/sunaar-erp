# Publish karne ke steps: 09-Oct-2026

Is publish mein: **RSO incentive ka October 2026 ka plan**. Ye cheezein bani hain:

1. **Diamond / Antique ka slab showroom ke share se.** Slab ab is se chuna ja sakta hai: showroom ki Diamond (ya Antique) sale ÷ showroom ki total sale. % RSO ki apni Diamond / Antique sale par hi lagta hai.
2. **"Kitty on bill".** Jis sale bill par Kitty (SLS discount + Draw discount) bill ki value ka 50% ya usse zyada ho, us bill par ek tay rakam: ₹25, Antique bill par ₹50, Diamond bill par ₹100. Ek bill par kai RSO hon to ye rakam un RSO mein barabar bant-ti hai (2 RSO aur ₹25: har ek ko ₹12.50). Floor Manager jaise log ginti mein nahi aate. Ye hissa sirf Super admin badal sakta hai.
3. **Plan Save na ho to pichhle mahine ka plan chalta rahega**, aur us mahine ka Finalize tab tak nahi hoga jab tak plan Save na ho.
4. **Plan ke number sirf Super admin aur Admin padh sakte hain.**
5. **Do purani kami theek hui:** "Incentive by head" ki pattiyon mein ab rang bharta hai, aur "Show history" mein ab wahi line dikhti hai jo badli hai.

Saath mein Set RSO Incentive par "Tag value below ₹" ki jagah ab "Tag number up to" likha hai. Hisaab wahi hai, sirf naam sahi kiya hai.

**Is baar database mein badlav hai:** do naye column (`targets.incentive_slabs.basis` aur `targets.incentive_settings.kitty_bill`). Isliye Step 2 (backup) aur Step 5 (migration) zaroori hain. Koi nayi table nahi, koi nayi migration file nahi (ginti 44 hi rahegi). Backend aur web dono badle hain, isliye Step 6 (build) aur Step 7 (restart) dono chahiye. Koi naya package nahi hai, isliye `npm ci` nahi chalana. Users par asar sirf restart ke 5–10 second ka hota hai.

**Publish ke baad ek kaam aur hai.** Naya plan publish se apne aap lagu nahi hota. Super admin ko October ka plan Set RSO Incentive par daal kar Save karna hai (neeche "Publish ke baad" hissa). Jab tak wo Save nahi hota, October pichhle mahine (September) ke plan par banega. Agar September ka plan bhi kabhi Save nahi hua tha, to October system ke andar bane purane plan par banega (Set RSO Incentive par "Template" ka nishaan). Dono haalat mein Incentive (₹) page par upar ek line ye bataegi. Agar October ka plan pehle se Save hai, to wahi chalta rahega.

**Publish hote hi kya badlega (plan Save karne se pehle bhi):** upar ke point 3, 4 aur 5. Inka poora haal neeche "Dhyan rakhne wali baatein" mein hai.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai. Asli data par abhi kuch nahi jaancha gaya. Asli data par pehli jaanch aap neeche "App check" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: do baatein

1. **Naye slab ke number abhi screen par mat daalna.** (Is file mein "ladder" ka matlab hai: ek head ke saare slab, neeche se upar tak.) 9 / 10 / 11 / 12 (Diamond) aur 27 / 28.5 / 30 / 33 (Antique) publish ke baad hi daalne hain. Purana code inhe RSO ke apne target ka % maan lega aur incentive galat banega.
2. **September ka total note kar lo (1 minute).** App mein Sales → Incentive (₹) kholo, mahina September 2026 chuno, aur upar ke "Total incentive" ka screenshot le lo. Agar "View live" button dikhe to use dabao aur us total ka bhi screenshot le lo. Step 8 mein yahi dobara dekhna hai.

## Laptop par: code GitHub par bhejna

Project folder ke terminal mein, ek-ek karke:

```
git add -A
```
```
git commit -m "RSO incentive Oct-2026: Diamond/Antique slab by showroom share, Kitty on bill shared between the bill's RSOs (Super admin only), plan must be saved before Finalize, tag-number wording" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `530e182..<naya> HEAD -> main` jaisa likha aaye aur koi `rejected` na ho.

---

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna, kuch nahi badalta)

```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && ls -lh ~/erp-backup-*.dump; df -h ~ | tail -1
```
**Theek hai agar:**
- pehli line mein `530e182` ho (05-Oct ka Category Norms wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho;
- aakhri line ke `Avail` mein kam se kam `5G` khali ho (naya backup lagbhag 3G ka banta hai).

Inme se kuch bhi alag ho to ruk jao aur screenshot bhejo.

Is step mein purane backup ki list bhi dikhti hai (`erp-backup-...dump`). Jo naam dikhen unhe dekh lo: Step 9 mein kaam aayenge.

### Step 2: backup (zaroori, iske bina aage nahi badhna)

```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-10-09.dump && ls -lh ~/erp-backup-2026-10-09.dump
```
**Theek hai agar:** aakhir mein file ka size dikhe (lagbhag `3.1G`) aur koi `error` na ho. Command password screen par nahi chhapti.

### Step 3: naya code server par lana

```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein naya commit dikhe, jiske aage `RSO incentive Oct-2026: Diamond/Antique slab by showroom share` likha ho. Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

### Step 4: migration ki ginti check karna

```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
**Theek hai agar:** `44` aaye. Is baar koi nayi file nahi judi: naye do column `targets-schema.sql` mein hain, jo list mein pehle se hai. Kuch aur aaye to ruk jao.

### Step 5: database update (migration)

```
cd /opt/sunaar-erp/backend && npm run migrate
```
**Theek hai agar:** har file ke aage `applied` aaye, unmein `targets-schema.sql applied` bhi ho, aur koi laal `ERROR` ya `Migration failed` na ho.

Is baar ka naya hissa sirf do column jodna hai. Purani rows mein `basis` apne aap `own_target` (purana niyam) ho jata hai aur `kitty_bill` khaali rehta hai. Jo migration pehle lag chuki hai, wo dobara chalane se kuch nahi badalti.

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

### Step 8: app check karna (plan daalne se pehle)

Browser mein app ka page ek baar refresh kar lo, phir Super admin login se:

- Home aur Sales Dashboard pehle jaise khulen.
- Set Targets → Set RSO Incentive khule. Diamond aur Antique / PJWS card par "Slab picked by" dikhe, aur usmein abhi "RSO's own target %" likha ho. Agar upar "From last month" ya "Template" ka nishaan dikhe, to iska matlab hai ki October ka plan abhi Save nahi hua: ye theek hai.
- Usi page par "Tag-number bonus" aur "Kitty on bill" naam ke hisse dikhen. "Kitty on bill" mein abhi "Off — no per-bill Kitty incentive this month." likha ho.
- Sales → Incentive (₹) → September 2026 kholo aur publish se pehle wale screenshot se milao. Kisi RSO ki row kholo: "Kitty on bill" ki koi line na ho.
  - **Agar page par upar koi nayi line nahi hai:** "Total incentive" wahi hona chahiye jo screenshot mein tha, aur "View live" dabane par bhi wahi.
  - **Agar upar "This month's incentive plan is not saved yet. ..." se shuru hone wali line dikhe** (seedhe, ya "View live" dabane par): iska matlab hai ki September ka plan kabhi Save nahi hua tha. Us line ke saath dikh raha total screenshot se alag ho sakta hai, kyonki aise mahine ka chalta hisaab pehle purane (June 2026 wale) ladder par banta tha aur ab pichhle mahine ke plan par banta hai (pichhle mahine ka plan bhi Save na ho, to system ke andar bane purane plan par, jisme gate aur tag bonus bhi lagte hain). Ye is publish ka jaana-bujha badlav hai. Jo mahina Finalize ho chuka hai, uska saved total (bina "View live" ke) tab bhi nahi badalna chahiye. Aisa dikhe to "Finalize & Save" ya "Re-finalize" mat dabana, aur dono screenshot bhej dena.
- Sales → Incentive (₹) → October 2026 khule. Agar October ka plan abhi Save nahi hai, to upar wahi line dikhegi ("This month's incentive plan is not saved yet. ..."). Ye theek hai: plan Save karte hi wo line chali jayegi. Us line ke saath October ka total bhi publish se pehle wale se alag ho sakta hai, usi wajah se jo September ke liye upar likhi hai.
- "Incentive by head" ki pattiyon mein ab rang bhara dikhe.
- Ek RSO login se (ya showroom manager login se) Sales → Incentive (₹) kholo: page pehle ki tarah khule.

Jahan upar wali line nahi dikh rahi aur phir bhi September ka total screenshot se alag aaye, wahan ruk jao aur dono screenshot bhejo. Khud kuch mat badalna.

### Step 9: purana backup hatana (Step 8 theek hone ke baad)

Disk par sirf naya backup rakhna hai. Purana backup tab tak rakho jab tak naya backup jaanch mein theek na nikle aur Step 8 mein app theek na chale.

04-Oct ke teesre publish ke baad disk par ek hi purana backup hona chahiye: `erp-backup-2026-10-04c.dump`. Agar Step 0 ki list mein yahi ek purana naam tha, to ye chalao:

```
cd ~ && /usr/pgsql-17/bin/pg_restore -l erp-backup-2026-10-09.dump > /dev/null && echo "Naya backup theek hai" && rm -v erp-backup-2026-10-04c.dump; ls -lh erp-backup-*.dump; df -h ~ | tail -1
```
`rm` poochhega, `y` dabana (root ka `rm` har file par `y` poochhta hai).

**Theek hai agar:** pehle `Naya backup theek hai`, phir `removed 'erp-backup-2026-10-04c.dump'` aaye, list mein sirf `erp-backup-2026-10-09.dump` bache, aur `Avail` lagbhag 3G badh jaye. Agar `Naya backup theek hai` nahi aaya, to command ne kuch delete nahi kiya: ruk jao aur screenshot bhejo.

**Agar Step 0 ki list mein koi aur naam tha**, ya ek se zyada purani file thi, to upar wali command mat chalao. Step 0 ka screenshot bhejo: har purani file ke poore naam ke saath command di jayegi. Naam dekhe bina koi backup mat hatana.

`web/dist-old` mat hatana: wo chhota hai, aur app ko turant purane web par wapas laane ke kaam aata hai.

---

## Publish ke baad: October ka plan screen par daalna

Ye kaam **Super admin** login se karna hai. Admin login se "Kitty on bill" wala hissa nahi badalta.

**Shuru karne se pehle page ek baar refresh kar lo.** Phir Set Targets → Set RSO Incentive → mahina **October 2026** → **Edit**. Diamond aur Antique / PJWS card par "Slab picked by" dikhna chahiye. **Agar "Slab picked by" nahi dikh raha to ruk jao: wo purani screen hai, us par naye number mat daalo** (page refresh karo; phone ki app ho to browser se kholo).

Phir screen ke kram mein, upar se neeche:

**1. "Kitty — negative cut & periods"**

| Field | Value |
|---|---|
| Negative cut basis | Fixed % (below) |
| Deduct % of negative | 10 |
| Kitty periods | Jo abhi hai wahi rehne do. (Plan ki line "RSO TARGET Salary*2 ( for 10 days )" ke baare mein aapne bataya ki wo pehle se set hai; uske liye kuch naya nahi bana.) |

**2. "Incentive slabs"**

"Kitty (net value)" card:

| ≥ Achievement % | Rate | Type |
|---|---|---|
| 0 | 3 | % |
| 100 | 5 | % |
| 175 | 8.5 | % |
| 300 | 10 | % |

"Diamond (% of sale)" card. Pehle **Slab picked by = Showroom share %** chuno, phir:

| ≥ Showroom share % | Rate | Type |
|---|---|---|
| 0 | 0.25 | % |
| 9 | 0.40 | % |
| 10 | 0.80 | % |
| 11 | 1 | % |
| 12 | 1.25 | % |

"Antique / PJWS (% of sale)" card. Pehle **Slab picked by = Showroom share %** chuno, phir:

| ≥ Showroom share % | Rate | Type |
|---|---|---|
| 0 | 0.10 | % |
| 27 | 0.20 | % |
| 28.5 | 0.35 | % |
| 30 | 0.50 | % |
| 33 | 0.60 | % |

Card mein slab kam hon to "Add diamond slab" / "Add antique slab" / "Add kitty slab" se jodo. Zyada hon to "Remove" se hatao. "Slab picked by" tabhi dikhta hai jab card mein kam se kam ek slab ho.

**Diamond / Antique ka slab kaise tay hoga** (aapne poochha tha: "ek rso ka diamond or antique target showroom ki sales pr depand krta h to set kese hoga"):

- Har RSO ke liye alag se kuch set **nahi** karna. Bas upar wala "Slab picked by = Showroom share %" aur slab ke number, mahine mein ek baar, phir Save.
- Share system khud sales se nikalta hai: **showroom ki Diamond (ya Antique) sale ÷ showroom ki total sale**. Iske liye koi number type nahi karna. Ye mahine bhar sales ke saath badalta rehta hai, aur mahina Finalize hone par pakka ho jata hai.
- Us showroom ke har RSO ka slab ek hi hota hai. Paisa har RSO ko apni Diamond (ya Antique) sale par milta hai.
- Example: showroom ki total sale ₹1,00,00,000, Diamond ₹10,40,000 → share 10.40% → 0.80% wala slab. Jis RSO ne apna Diamond ₹4,00,000 becha, use ₹3,200.
- "Total sale 80% se kam ho to ek slab neeche" ke liye showroom ka Total Sale target chahiye (Set Showroom Targets, pehle jaisa).
- RSO ka apna Diamond / Antique target is tareeke mein slab chunne ke kaam nahi aata. Ye wahi number hai jo Set RSO Targets par, ya RSO targets ki Excel ke "Diamond x" aur "Antique/PJWS x" column mein bhara jata hai. "Showroom share %" chunne ke baad in dono column ka number slab nahi chunta. Inhe badalne ya hatane ki zaroorat nahi: jaise hain waise rehne do.
- Jis RSO ne mahine mein do ya zyada showroom mein becha, uska share un sab showroom ko jod kar banta hai.
- Agar aapka matlab kuch aur tha (jaise RSO ki apni Diamond sale ÷ RSO ki apni total sale), to Save karne se pehle ek example likh kar bhej dijiye.

"Kitty Collection (flat ₹)" card: **is card ke saare slab "Remove" se hata do** (do hone chahiye: 90 par ₹1,000 aur 100 par ₹1,500). Aapne ye incentive October se band kiya hai. Slab hatne ke baad card mein "No slabs configured for this head." likha aayega, aur Save ke baad Incentive (₹) par RSO ki row mein Collection ki line nahi aayegi. **Har RSO ka Collection target Set RSO Targets par jaisa hai waisa hi rehne do:** Kitty ke gate (neeche point 4 mein "Collection target" 75 aur 90) usi se chalte hain.

**3. "Tag-number bonus"**

| Bonus | Tag number up to | Bonus % | From slab number |
|---|---|---|---|
| Diamond | 70000 | 0.50 | 1 |
| Antique / PJWS | 70000 | 0.25 | 1 |

- "From slab number" dono mein **1**: aapka faisla hai ki extra sabse neeche wale (flat) slab par bhi milega.
- "Tag number up to" dono mein **70000**: aapka faisla hai ki tag 70000 khud bhi gina jayega.
- Jo bonus pehle se hain, unke baaki field (head, main category) jaise hain waise rehne do; bas dekh lo ki ek ka head "Diamond" hai aur doosre ka "Antique / PJWS". Koi bonus kam ho to "Add bonus" se jodo. **Naya bonus hamesha head "Diamond" ke saath khulta hai: Antique wale bonus mein head ko "Antique / PJWS" kar do, warna Antique par extra nahi milega.** "main category" ko "(all categories)" rehne do.

**4. "Gates (slab shifts)"**

Ye chhah gate hone chahiye, har ek mein "Slabs to shift" = 1:

| Head | Metric | Direction | % threshold |
|---|---|---|---|
| Diamond | Store total sale | Down — if below % | 80 |
| Antique / PJWS | Store total sale | Down — if below % | 80 |
| Kitty | Kitty vs store kitty target | Down — if below % | 80 |
| Kitty | Kitty vs store kitty target | Up — if ≥ % | 100 |
| Kitty | Collection target | Down — if below % | 75 |
| Kitty | Collection target | Up — if ≥ % | 90 |

Koi gate kam ho to "Add gate" se jodo. Diamond ya Antique / PJWS par pichhle mahine ka koi "Up" gate bacha ho to use "Remove gate" se hata do: plan mein in dono ke liye sirf "Down" hai. In chhah ke alawa koi aur gate dikhe to use hatane se pehle poochh lo.

**5. "Kitty on bill"** (sirf Super admin)

| Field | Value |
|---|---|
| Rule | On |
| Min Kitty share % | 50 |
| Gold Plain bill ₹ | 25 |
| Antique bill ₹ | 50 |
| Diamond bill ₹ | 100 |
| Others items | Not counted |

Ye value pehle se bhari milengi; sirf Rule ko **On** karna hai aur baaki mila lena hai.

"Which rate a bill gets" table bhi pehle se bhari milegi. Aisi honi chahiye:

| Items on the bill | Paid as |
|---|---|
| Gold Plain only | Gold Plain · ₹25 |
| Diamond only | Diamond · ₹100 |
| Antique only | Antique · ₹50 |
| Gold Plain + Diamond | Gold Plain · ₹25 |
| Diamond + Antique | Diamond · ₹100 |
| Gold Plain + Antique | Antique · ₹50 |
| Gold Plain + Diamond + Antique | Antique · ₹50 |

Ek bill par ek se zyada RSO hon to bill ki rakam un RSO mein barabar bant-ti hai (5 RSO aur ₹25: har ek ko ₹5). Iske liye screen par kuch set nahi karna.

**6. "Special tag incentives"**

Naye plan mein iska zikr nahi hai. Agar October ka plan abhi Save nahi hai (upar "From last month" ka nishaan hai), to jo tag yahan dikh rahe hain wo pichhle mahine ke hain. **Save karne ke baad hi wo October par lagu honge**; Save se pehle October ke hisaab mein special tag nahi lagte. Isliye list dekh lo, aur jo tag October mein nahi chahiye use hata do.

**7. Save**

Neeche **Save incentive** dabao. "Incentive config saved" aana chahiye. Iske baad Sales → Incentive (₹) → October 2026 par upar wali "This month's incentive plan is not saved yet. ..." line nahi dikhni chahiye.

### Dhyan rakhne wali baatein

- **Naye ladder ke number publish se pehle mat daalna.** Ye hissa Step 7 (restart) ke baad hi karna hai.
- **Plan Save na ho to kya hoga (naya tareeka).** Jis mahine ka plan Set RSO Incentive par Save nahi hua, wo mahina **pichhle mahine ke plan par chalta rahega**. Agar pichhle mahine ka plan bhi Save nahi tha, to wo mahina system ke andar bane purane plan par chalta hai; Set RSO Incentive par tab "Template" ka nishaan dikhta hai. Pehle aisa mahina, uske RSO targets ke Excel import ya Finalize ke baad, chupchaap purane (June 2026 wale) ladder par chala jata tha; ab aisa nahi hoga. Teen baatein yaad rakho:
  - Sales → Incentive (₹) par upar ye line dikhegi: "This month's incentive plan is not saved yet. It is worked out on last month's plan until it is saved on Set RSO Incentive." (Template wali haalat mein "last month's plan" ki jagah "the built-in template" likha aata hai.)
  - Us mahine ka **Finalize tab tak nahi hoga jab tak plan Save na ho**. "Finalize & Save" ya "Re-finalize" dabane par ye aayega: "Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on last month's plan." (Template wali haalat mein aakhir mein "... on the built-in template." likha aata hai.) Kuch save nahi hota.
  - Isliye har mahine (November mein bhi) Set RSO Incentive kholo, **Edit** dabao, plan dekh lo aur neeche **Save incentive** dabao (ye button Edit dabane ke baad hi dikhta hai; kuch badalna zaroori nahi). Save se pehle us mahine ka sirf "Kitty periods" apna rehta hai (agar Excel se aaya ho), baaki sab pichhle mahine ka; aur pichhle mahine ke special tag Save ke baad hi lagte hain.
- **Ye purane mahino par bhi lagu hai.** Agar kisi purane mahine (jaise September) ka plan kabhi Save nahi hua tha, to uska Finalize ya Re-finalize bhi tab tak nahi hoga. Pehle Set RSO Incentive par wo mahina chuno, **Edit** dabao, jo plan dikhe use dekh lo ki us mahine ke liye sahi hai, **Save incentive** dabao, phir Finalize karo. Jo mahina pehle se Finalize hai, uska saved total apne aap nahi badalta.
- **Showroom Manager, Floor Manager aur Other Staff ka Finalize** pehle jaisa hi hai; ye rok sirf RSO incentive par hai.
- **Plan ke number kaun padh sakta hai:** ab sirf Super admin aur Admin. RSO ya manager login plan ke number server se bhi nahi padh sakta. Wo Sales → Incentive (₹) par apna hisaab pehle ki tarah dekhte hain.
- **Admin ko kya dikhega:** "Kitty on bill" ka hissa sirf padhne ke liye, upar ye line: "Only a Super admin can change this section." Admin baaki sab (slab, Slab picked by, tag bonus, gate, special tag) pehle ki tarah badal sakta hai. Admin Save kare to "Kitty on bill" jaisa tha waisa hi rehta hai. Jis mahine mein koi rule nahi hai wahan Admin ko "Not set up. A Super admin sets this rule." dikhega.
- **Purana khula page ya phone ki purani app:** October ka plan sirf us screen par daalo jahan Diamond aur Antique / PJWS card par "Slab picked by" dikhta hai. Agar "Slab picked by" nahi dikh raha, to wo screen purani hai (publish se pehle ka khula page, ya phone par install ki hui app). Us par naye number mat daalo aur Save mat dabao. Pehle page refresh karo; phone ki app ho to browser se kholo. Purani screen se pehli baar Save ho jata hai, par purane niyam par (RSO ke apne target ka %), aur 9 / 10 / 11 / 12 wale number se incentive galat banega. Naya plan Save hone ke baad purani screen se Save karne par "Load the saved configuration before saving." aata hai; tab bhi refresh karke dobara karo.
- **Phone ki app (Android):** agar staff phone par alag se install ki hui app chalate hain, to usmein purani screen tab tak rahegi jab tak nayi app nahi banti. Purani screen par "Kitty on bill" ki line aur plan Save na hone wali line nahi dikhegi, par rakam total mein judi hogi. Browser se kholne par ye dikkat nahi hai.

### Plan ki jo baatein pehle se set hain

Inke liye kuch naya nahi bana, aur aapse kuch poochhna baaki nahi hai:

- "RSO TARGET Salary*2 ( for 10 days )": aapne bataya ki ye pehle se set hai.
- Kitty ka "one slab up": aapne bataya ki ye pehle se set hai. Screen par jo "Up" gate hai (100 par) wahi chalta hai.
- Kitty Collection ki flat rakam: aapne October se band ki hai (upar point 2 mein card ke slab hatane hain).
- Diamond ka sabse upar ka slab: plan ke hisaab se 12, jaisa upar ki table mein hai.

---

## App check: is badlav ke liye (plan Save karne ke baad)

**Set RSO Incentive par (October 2026):**

- Diamond aur Antique / PJWS card par "Slab picked by: Showroom share %" likha ho, aur slab ke column ka naam "≥ Showroom share" ho.
- Upar ki patti mein "Kitty on bill: On" aur neeche "≥ 50% of bill" ho.
- "Kitty on bill" hisse mein ye line ho: "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill value." Neeche Rule On, Min Kitty share % 50%, Gold Plain bill ₹25, Antique bill ₹50, Diamond bill ₹100, Others items Not counted, aur table ki saat line.
- "Tag-number bonus" mein do bonus hon. Ek ki line "Diamond" se shuru ho aur usmein "+0.5%" ho. Doosre ki line "Antique / PJWS" se shuru ho aur usmein "+0.25%" ho. Dono mein "tag number up to 70000, from slab 1 up" likha ho.
- "Kitty Collection (flat ₹)" card mein "No slabs configured for this head." likha ho.
- Upar "From last month" ya "Template" ka nishaan ab na ho.
- Page ke sabse neeche "Change history" ke paas **"Show history"** dabao aur sabse upar wala (aaj ka) Save kholo. "slabs" ke aage ye likha ho ki pehle kitni line thi aur ab kitni hain, aur neeche "What changed in slabs" mein slab ki line ek-ek karke dikhen (12 tak; usse zyada hon to baaki ki ginti). Diamond aur Antique ki line mein "showroom_share" likha dikhe. Pehle yahan dono taraf wahi pehli do line dikhti thi, isliye badlav padha nahi jata tha.
- Ek baar Admin login se bhi dekho: "Kitty on bill" ke upar "Only a Super admin can change this section." ho, aur Edit dabane par bhi wo hissa sirf padhne wala rahe.

**Sales → Incentive (₹) par (October 2026, RSO):**

- Upar "This month's incentive plan is not saved yet. ..." wali line ab na ho.
- "Incentive by head" ki har patti mein rang bhara ho, aur kisi showroom ko kholne par uski pattiyon mein bhi.
- Kisi RSO ki row kholo. Diamond aur Antique / PJWS ki line is tarah ki ho (rakam aapke data ki hongi): "showroom share 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000". Calculator se mila lo: pehli rakam ÷ doosri rakam × 100 = share. Share do decimal tak kaat kar dikhta hai, round nahi hota (8.99 kabhi 9 nahi dikhega).
- Usi row mein "Kitty on bill" ki line ho: jaise "3 bills with Kitty at 50% or more of the bill · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12.50", ya "no qualifying bill". Yahan rakam wo hai jo is RSO ko mili, bantne ke baad.
- RSO ki row mein Collection ki koi line na ho.
- "Bill-wise list" kholo. Ek bill chuno aur use sales data ("Tag Wise Sales Details (HO)") se milao: bill ki value, SLS discount + Draw discount ka jod, aur wo jod bill ka 50% ya zyada hai ya nahi. **Asli data par ye pehli jaanch hai.**
- **Do RSO wala bill:** "Bill-wise list" mein aisa bill dhoondho jiski line mein "split between 2 RSOs" likha ho (jaise "₹25 split between 2 RSOs"). Uski rakam aadhi honi chahiye (₹25 ka ₹12.50). Doosre RSO ki row mein bhi wahi bill usi aadhi rakam ke saath dikhe. Rakam sirf un bechne walon mein bant-ti hai jinki is mahine is page par RSO ki row hai. Isliye agar bill par doosra aadmi Floor Manager hai, ya aisa RSO hai jiski is mahine yahan row nahi hai, ya uska us bill par sirf wapsi (return) hai, to RSO ko poori rakam milti hai aur "split" nahi likha hota: ye sahi hai. Aisa bill abhi na mile to ye jaanch baad mein kar lena; iske liye rukna nahi.
- **October Finalize karne se pehle** "Bill-wise list" ke 8–10 bill sales report se mila lena: bill ki value, SLS + Draw discount, aur bill par kis-kis ne becha.
- **Agar har RSO par "no qualifying bill" aaye**, to ho sakta hai sales data mein SLS discount / Draw discount ke column khaali aa rahe hon. Ye asli data par jaancha nahi gaya hai. Screenshot bhejo.
- List ke neeche wali line mein "+ Kitty on bill" aur "Diamond and Antique / PJWS slabs are picked by showroom share." likha ho.
- Page khulne mein pehle se bahut zyada samay lage to bata do (asli data par iski raftaar naapi nahi gayi hai).
- "Download CSV" mein "Kitty on bill (₹)" naam ka column ho. File mein har rakam poore rupaye mein hoti hai, isliye ₹12.50 wahan 13 dikhega. Screen par paise dikhte hain. File mein bhi paise chahiye hon to bata dena, jod diye jayenge. File mein "Collection (₹)" ka column rahega, par usmein 0 aayega.
- September 2026 dobara dekho: jaisa Step 8 mein dikha tha waisa hi ho, "Kitty on bill" ki line na ho, aur uski CSV mein ye naya column na ho.
- Phone par bhi ek RSO ki row aur "Bill-wise list" khol kar dekho: kuch kata ya chadha hua na ho.

**RSO ya showroom manager login se:**

- Sales → Incentive (₹) pehle ki tarah khule: RSO ko apni row, manager ko apne showroom ke RSO. Manager ko apne RSO ki "Bill-wise list" mein us RSO ke doosre showroom wale bill bhi dikhte hain (bill number, showroom, date, rakam; customer ka naam ya mobile nahi). Aapne ise aise hi rakhne ko kaha hai.
- Menu mein "Set RSO Incentive" na dikhe (ye pehle bhi nahi dikhta tha). Plan ke number server se padhne par jo nayi rok lagi hai, wo screen par nahi dikhti; uski jaanch laptop ke test mein hui hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai.

**Is publish ki ek khaas baat:** agar October ka naya plan Save ho chuka ho aur uske baad purane code par wapas jaana pade, to pehle zaroor poochho. Purana code "Slab picked by" aur "Kitty on bill" ko nahi jaanta: wo naye ladder (9 / 10 / 11 / 12 aur 27 / 28.5 / 30 / 33) ko RSO ke apne target ka % maan kar hisaab karega.

---

## Record: 09-Oct-2026

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: September ka screenshot | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 2 | | abhi baaki | |
| 3 | | abhi baaki | |
| 4 | | abhi baaki | |
| 5 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 | | abhi baaki | |
| 9 | | abhi baaki | |
| October ka plan Save | | abhi baaki | |
| App check (plan ke baad) | | abhi baaki | |
