# Publish karne ke steps: 16-Oct-2026

> **Baad ki baat (16-Oct-2026, 10:30 IST):** ye publish `cd23813` ke roop mein ho chuka hai. Usi din aapne do niyam badle: aakhri cycle ka negative ab "Deduct %" par katta hai ("last wale me to cut krna he hame"), aur jo cycle shuru nahi hui wo na dikhti hai na banti hai. Option ka naam ab "Carry to next cycle, cut on last" hai. Neeche ke point A.4, "Kitty periods 1" wali baat aur "Mahine ke beech mein dhyan" ab purane hain; naye steps [PUBLISH_STEPS_2026-10-16b.md](PUBLISH_STEPS_2026-10-16b.md) mein hain. Ye file record ke liye waisi hi rakhi hai.

Is publish mein **do kaam** hain, aur dono ek hi publish mein saath jaate hain:

- **A. RSO Kitty ka naya niyam:** negative cycle ka koi cut nahi, wo agle cycle mein jaata hai. Aapne image bheji thi (Table 1 = aaj ka tareeka, Table 2 = naya tareeka) aur likha tha: "is image me dekho abhi hum 1 jese incentive de rhe h RSO ko but ab haum 2 ke jese denege ... only RSO". Iski baat neeche points 1–6 mein hai.
- **B. Super admin ke liye "Undo finalize":** aapne likha tha: "ek yaar Super Admin ko Right chaiye ki incentive finalizz hone ke baad wo unko undu kr paye galti se finaliz ho gya oct ka showroom manager ka to ab wo live nhi claculte kr paa rha h". Iski baat neeche "B. Undo finalize" mein hai.

### A. RSO Kitty: negative cycle agle cycle mein

1. **Set RSO Incentive par "Negative cut basis" mein teesra option:** **"No cut, carry to next cycle"**. Is option par upar ki patti mein "Negative cut" ka tile **"No cut"** padhta hai, aur uske neeche chhota naam **"Carry forward"**. Purane do option ("Fixed % (below)" aur "Previous period's slab %") jaise the waise hi hain.
2. **Is option par:** jis cycle ki Final Value negative ho, us cycle ka incentive ₹0, aur **koi cut nahi**. Wo negative agle cycle mein **"Old Cycle Premature"** ban kar ghatta hai. Final Value = New Value − PreMature + Old Cycle Premature. Final Value 0 ya usse zyada ho to incentive = Final Value × slab %.
3. **Slab New Value ÷ cycle ke target se chunta hai**, jaise aaj. Ye aapka jawab tha: "New Value ÷ Target = 100%".
4. **Aakhri cycle ke baad jo negative bache, wo mahine ke saath khatam.** Ye aapka jawab tha: "Mahine ke saath khatam". Agla mahina 0 se shuru hota hai.
5. **Aapka Table 2:** ₹0 + ₹0 + ₹120 = **₹120**. Aaj ke tareeke ("Fixed %", 10%) par yahi RSO **−₹300** (Table 1).
6. **Sirf RSO.** Showroom Manager, Floor Manager aur Other Staff ka Kitty nahi badalta.

### B. Undo finalize (sirf Super admin)

Ab tak jo mahina Finalize ho jata tha, uska hisaab hamesha saved hisaab (snapshot) se padha jata tha. "View live" sirf Admin aur Super admin ko, sirf unke apne liye, live dikhata tha; baaki sab ko saved hisaab hi dikhta tha, aur wapas live par jaane ka koi raasta nahi tha. October ka Showroom Manager galti se Finalize ho gaya, isliye wo ab live nahi banta.

1. **Kahan:** Sales → Incentive (₹) → mahina → tab (RSO, Showroom Manager, Floor Manager ya Other Staff). Jo tab finalize hai (upar "✓ Finalized" likha hota hai), us par Super admin ko ek naya button dikhta hai: **"Undo finalize"**, "View live" ke theek baad. Phone par ye "More actions" ke andar hai.
2. **Kya karta hai:** us mahine ke us ek tab ka saved hisaab (snapshot) hata deta hai. Uske baad us tab ka hisaab **sab ke liye phir se live** banta hai: Super admin, Admin, managers aur Showroom Manager khud, bilkul waise jaise pehle Finalize se pehle banta tha. Button "Re-finalize" ki jagah phir **"Finalize & Save"** ho jata hai, aur baad mein wo pehle Finalize ki tarah hi chalta hai.
3. **Reason zaroori hai** (kam se kam 3, zyada se zyada 500 akshar), jaise Unlock mein. Reason aapke naam ke saath Change history mein likha jata hai.
4. **Hata hua hisaab khota nahi:** poora snapshot (har vyakti ki rakam aur total) Change history mein **"Finalize undone"** naam se rehta hai: Showroom Manager, Floor Manager aur Other Staff ka **Set Targets → Set Staff Incentive** par, RSO ka **Set Targets → Set RSO Incentive** par, us mahine ki "Change history" mein.
5. **Ek baar mein ek mahina aur ek tab.** October ke Showroom Manager ka undo October ke RSO, Floor Manager aur Other Staff ke saved hisaab ko nahi chhuta. Mahine ke target, plan (slab), score aur lock bhi nahi badalte. Mahina lock ho to bhi undo hota hai (Finalize bhi lock nahi dekhta), aur lock waisa hi rehta hai.
6. **Sirf Super admin.** Admin ko ye button nahi dikhta, aur server bhi Admin ko mana kar deta hai. "Finalize & Save" aur "Re-finalize" pehle ki tarah Admin aur Super admin dono kar sakte hain.
7. **RSO tab ka ek niyam:** jis mahine ka RSO plan (Set RSO Incentive) us mahine ke liye khud Save nahi hua, uska RSO Undo mana ho jata hai, aur laal line mein aata hai: `Save this month's plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized.` Wajah: aise mahine ko "Finalize & Save" pehle se mana karta hai, to undo ke baad wo kabhi dobara finalize nahi ho pata. Ilaaj: pehle us mahine ka plan Set RSO Incentive par Save karo, phir Undo. Showroom Manager, Floor Manager aur Other Staff par ye niyam nahi hai.

### Dono kaam: kya apne aap badalta hai, database, jaanch

**Publish se koi mahina apne aap nahi badalta.** July, August, September, aur October bhi, tab tak usi option par rehte hain jis par Save hain, jab tak October ko naye option par Save nahi kiya jata. Ye kaam neeche "Publish ke baad, kaam 2" mein hai. Isi tarah har finalize hua mahina, October ka Showroom Manager bhi, finalize hi rehta hai jab tak Super admin "Undo finalize" nahi dabata. Ye kaam neeche "Publish ke baad, kaam 1" mein hai.

**Is baar database mein badlav hai:** ek nayi migration file, `backend/db/migrations/2026_10_16_kitty_carry_next_period.sql`. Database mein "Negative cut basis" ki ek jaanch (CHECK) ho sakti hai jo sirf do value maanti hai: `fixed_pct` aur `prev_period_slab`. Ye migration use teen value ka kar deti hai, taaki teesri value `carry_next_period` Save ho sake. Ye bhi ho sakta hai ki live database mein is column par koi jaanch hi na ho (agar ye column app ne chalte-chalte khud joda tha). Tab migration teen value wali jaanch jod deti hai, aur har Save hui row usmein pass hoti hai, kyonki Save sirf yahi teen value likhta hai. Koi nayi table nahi, koi naya column nahi, aur koi Save hui row nahi badalti, isliye kisi purane mahine ka paisa nahi badalta. Isliye Step 2 (backup) aur Step 5 (migration) zaroori hain. Migration ki ginti 44 se 45 ho jayegi. Web (screen) aur backend (Kitty ka hisaab aur Undo finalize) dono badle hain, isliye Step 6 (build) aur Step 7 (restart) bhi chahiye. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Undo finalize ke liye bhi Step 5 zaroori hai.** Change history ki table (`audit.entity_change_events`) mein ek jaanch (CHECK) hai jo sirf jaane-pehchane kaam ke naam maanti hai (create, update, delete, deactivate, lock, unlock, copy, finalize). Undo apne record ko naye naam `unfinalize` se likhta hai, isliye us list mein ye ek naam juda hai. Ye list file `backend/db/migrations/2026_09_20_entity_change_events.sql` mein hai. Ye file pehle se migration ki list mein hai aur har publish ke Step 5 mein dobara chalti hai; is baar wo jaanch ko chauda kar degi. Koi nayi table, koi naya column nahi, aur Change history ki koi purani row nahi badalti. Ye koi nayi file nahi hai, isliye ginti 45 hi rehti hai (nayi file sirf Kitty wali hai).

**Agar Step 5 (migration) chhoot jaye:** naya code chalega. Agar database mein abhi purani do value wali jaanch hai, to October ko "No cut, carry to next cycle" par Save karne par screen par ye error aayega: `"No cut, carry to next cycle" cannot be saved yet: the database update for it has not been applied. Nothing was saved.` Kuch bhi Save nahi hoga. Baaki har Save aur Sales → Incentive (₹) ka har page pehle jaisa chalega. Ilaaj: Step 5 chalao, phir Save dobara karo. Iske liye restart nahi chahiye. Agar database mein ye jaanch thi hi nahi, to ye Save Step 5 ke bina bhi ho jayega; Step 5 phir bhi chalana hai, wo teen value wali jaanch jod deti hai.

**Undo finalize par, agar Step 5 chhoot jaye:** Super admin ke reason likh kar "Undo finalize" dabane par page par laal line mein ye aayega: `Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized.` Kuch nahi hatta: mahina finalize hi rehta hai, pehle jaisa. Ilaaj: Step 5 chalao, phir "Undo finalize" dobara dabao. Iske liye bhi restart nahi chahiye. Baaki sab (Finalize, Re-finalize, Lock, Unlock, Copy) Step 5 ke bina bhi pehle jaisa chalta hai.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai, aapke dono Table bhi usmein hain. Undo finalize bhi laptop par nakli data par jaancha gaya: server ke test, database wale test (PGlite par, laptop ke andar), aur browser mein Super admin ka Showroom Manager undo aur Admin ko button na dikhna. Asli data par kuch bhi nahi jaancha gaya. Kitty wali migration laptop par chhah tarah ke test database par chala kar dekhi gayi hai, aur Change history wali jaanch purani aur nayi dono haalat mein (PGlite par); asli database par nahi. Asli data par pehli jaanch aap neeche "Save ke baad" wale hisse mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: ek screenshot (1 minute)

App mein Sales → Incentive (₹) kholo, mahina **September 2026** chuno, aur upar ke "Total incentive" ka screenshot le lo. Agar "View live" button dikhe to use dabao aur us total ka bhi screenshot le lo. Step 8 mein yahi dobara dekhna hai.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/RSO_KITTY_CARRY_PROGRESS.md` mein "TAYAAR" likha ho. Wo line dono kaam (Kitty aur Undo finalize) ke tayaar hone par hi "TAYAAR" kahegi.

```
git add -A
```
```
git commit -m "RSO Kitty: negative cut basis No cut, carry to next cycle (a negative cycle pays 0 and carries to the next, the leftover ends with the month); Super admin Undo finalize (one class's payout month back to live, the removed snapshot kept in Change history)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.
Agar ye kaam aap pehle hi commit kar chuke hain, to commit wali command `nothing to commit` kahegi. Ye theek hai: seedhe push wali command chalao. Agar sirf Kitty wala kaam pehle commit hua tha, to ye command baaki Undo finalize wala kaam commit karegi; naam mein dono kaam likhe hain, ye bhi theek hai.

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna, kuch nahi badalta)
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && ls -lh ~/erp-backup-*.dump; df -h ~ | tail -1
```
**Theek hai agar:**
- pehli line mein `a1af44c` ho (10-Oct ka teesra publish, "Kitty on bill: rule as upsell % ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho;
- aakhri line ke `Avail` mein kam se kam `5G` khali ho (naya backup lagbhag 3G ka banta hai).

Is step mein purane backup ki list bhi dikhti hai (`erp-backup-...dump`). Jo naam dikhen unhe dekh lo: Step 9 mein kaam aayenge.

**Agar pehli line mein `a1af44c` nahi hai:**
- **`faca49e`, `5c6769d` ya `86e945a` hai:** matlab 10-Oct ke kuch publish server par nahi hue the. Koi baat nahi, isi file ke steps aage chalao: Step 3 ka pull wo kaam bhi saath le aayega. Bas October ke "Kitty on bill" ke liye [PUBLISH_STEPS_2026-10-10c.md](PUBLISH_STEPS_2026-10-10c.md) ka "Publish ke baad" aur "Save ke baad" hissa bhi baad mein karna hai.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 2: backup (zaroori, iske bina aage nahi badhna)
```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-10-16.dump && ls -lh ~/erp-backup-2026-10-16.dump
```
**Theek hai agar:** aakhir mein file ka size dikhe (lagbhag `3.1G`) aur koi `error` na ho. Command password screen par nahi chhapti.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "RSO Kitty: negative cut basis No cut, carry to next cycle ...; Super admin Undo finalize ..." aaye. Agar laptop par commit aapne kisi aur naam se kiya tha, to yahan wahi naam dikhega; ye bhi theek hai. Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

### Step 4: migration ki ginti check karna
```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
**Theek hai agar:** `45` aaye. Is baar ek nayi file judi hai (`migrations/2026_10_16_kitty_carry_next_period.sql`). Undo finalize ki file (`migrations/2026_09_20_entity_change_events.sql`) pehle se list mein hai, isliye wo ginti nahi badhati. Kuch aur aaye to ruk jao.

### Step 5: database update (migration)
```
cd /opt/sunaar-erp/backend && npm run migrate
```
**Theek hai agar:** har file ke aage `applied` aaye, unmein `✓ migrations/2026_09_20_entity_change_events.sql applied.` ho, aage chal kar `✓ targets-schema.sql applied.` aur uske theek baad `✓ migrations/2026_10_16_kitty_carry_next_period.sql applied.` ho, aur koi `✗ Migration failed` na ho.

Kitty wali migration sirf jaanch (CHECK) ko teen value ka karti hai (aur jahan jaanch thi hi nahi, wahan teen value wali jaanch jod deti hai). `2026_09_20_entity_change_events.sql` Change history ki jaanch mein `unfinalize` jodti hai, taaki Undo finalize apna record likh sake. Dono mein koi row nahi badalti, aur dobara chalane se kuch nahi badalta. Agar `✗ Migration failed` aaye to ruk jao aur screenshot bhejo: app abhi purane code par hi chal raha hai (naya code Step 7 ke restart se chalu hota hai), isliye kuch nahi bigda.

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

### Step 8: app check karna (October ka Undo aur Save karne se pehle)
- Browser mein app ka page ek baar refresh karo. Home aur Sales Dashboard pehle jaise khulen.
- Set Targets → Set RSO Incentive kholo aur mahina October 2026 chuno. "Kitty — negative cut & periods" card mein "How negative cuts and periods work" par click karo. Usmein ek naya hissa ho jo "No cut, carry to next cycle = nothing is cut and the Deduct % is not used." se shuru hota hai. Ye naye version ki pehchaan hai.
- Usi card mein "Negative cut basis" abhi wahi ho jo publish se pehle Save tha (jaise "Fixed % (below)"). Publish se ye nahi badalta.
- Sales → Incentive (₹) → September 2026 kholo aur publish se pehle wale screenshot se milao: "Total incentive" wahi ho, aur "View live" dabane par bhi wahi.
- Sales → Incentive (₹) → October 2026 pehle ki tarah khule. Kisi RSO ki row kholo: Kitty ki line abhi pehle jaisi dikhegi (negative cycle par "cut −₹..." bhi), kyonki October abhi naye option par Save nahi hai. Ye theek hai.
- **Super admin login se:** Sales → Incentive (₹) → October 2026 → **Showroom Manager** tab. Upar "✓ Finalized ..." ho, aur "View live" ke baad ek naya button **"Undo finalize"** dikhe (phone par pehle "More actions" dabao). Ye Undo finalize wale naye version ki pehchaan hai. **Abhi mat dabao:** ye kaam neeche "Publish ke baad, kaam 1" mein hai.
- Jis bhi mahine ka koi tab finalize hai (jaise September), wahan bhi Super admin ko "Undo finalize" dikhega. Wahan use mat dabana: wo us mahine ka saved hisaab hata deta hai.

Agar September ka total screenshot se alag aaye, ya "How negative cuts and periods work" mein naya hissa na dikhe, ya Super admin ko October ke Showroom Manager tab par "✓ Finalized" ke saath "Undo finalize" na dikhe (page refresh karke bhi), to ruk jao aur screenshot bhejo. (Agar us tab par "✓ Finalized" hi nahi hai aur "Live · config-driven" likha hai, to wo pehle se live hai: tab "Undo finalize" nahi dikhta, aur kaam 1 ki zaroorat nahi. Phir bhi screenshot bhej do.)

### Step 9: purana backup hatana (Step 8 theek hone ke baad)

Disk par sirf naya backup rakhna hai. Purana backup tab tak rakho jab tak naya backup jaanch mein theek na nikle aur Step 8 mein app theek na chale.

09-Oct ke publish ke baad disk par ek hi purana backup hona chahiye: `erp-backup-2026-10-09.dump` (10-Oct ke teeno publish mein backup nahi bana tha). Agar Step 0 ki list mein yahi ek purana naam tha, to ye chalao:

```
cd ~ && /usr/pgsql-17/bin/pg_restore -l erp-backup-2026-10-16.dump > /dev/null && echo "Naya backup theek hai" && rm -v erp-backup-2026-10-09.dump; ls -lh erp-backup-*.dump; df -h ~ | tail -1
```
`rm` poochhega, `y` dabana (root ka `rm` har file par `y` poochhta hai).

**Theek hai agar:** pehle `Naya backup theek hai`, phir `removed 'erp-backup-2026-10-09.dump'` aaye, list mein sirf `erp-backup-2026-10-16.dump` bache, aur `Avail` lagbhag 3G badh jaye. Agar `Naya backup theek hai` nahi aaya, to command ne kuch delete nahi kiya: ruk jao aur screenshot bhejo.

**Agar Step 0 ki list mein koi aur naam tha**, ya ek se zyada purani file thi, to upar wali command mat chalao. Step 0 ka screenshot bhejo: har purani file ke poore naam ke saath command di jayegi. Naam dekhe bina koi backup mat hatana.

`web/dist-old` mat hatana: wo chhota hai, aur app ko turant purane web par wapas laane ke kaam aata hai.

## Publish ke baad, kaam 1: October ke Showroom Manager ka Finalize hatana (Undo finalize)

Ye kaam **sirf Super admin** login se hota hai. Dono kaam ek doosre se alag hain; kisi bhi kram mein kar sakte ho.

1. **Pehle ek screenshot (record ke liye):** Sales → Incentive (₹) → October 2026 → **Showroom Manager** tab. Upar ka total aur "✓ Finalized ..." wali line ka screenshot le lo. Ye hisaab Change history mein bhi rahega; screenshot sirf baad mein milane ke liye hai.
2. Browser mein page ek baar **refresh** karo. (Publish se pehle khule page par "Undo finalize" nahi hota.)
3. **Sales → Incentive (₹)** kholo, mahina **October 2026** chuno, aur **Showroom Manager** tab dabao. Upar "✓ Finalized ..." likha hoga, aur button "Re-finalize" hoga.
4. Agar button **"View saved"** dikh raha hai (matlab aap abhi live dekh rahe ho), to pehle "View saved" dabao. "Undo finalize" sirf saved hisaab par dikhta hai.
5. **"Undo finalize"** dabao. Ye "View live" ke baad wala button hai; phone par pehle "More actions" dabao.
6. Ek box khulega, jiska title hai **"Undo finalize — Showroom Manager incentive, Oct 2026?"**. Usmein likha hoga ki Oct 2026 ka saved Showroom Manager hisaab (kitne manager, kitne ₹ ka) hatega, sab ko phir se live figures dikhenge, aur hata hua hisaab Set Staff Incentive ki Change history mein rahega.
7. **"Reason (required)"** mein wajah likho, jaise: `Galti se finalize hua tha, October abhi chal raha hai`. Kam se kam 3 akshar chahiye; reason ke bina laal "Undo finalize" button nahi dabta.
8. Box ka laal **"Undo finalize"** button dabao.

**Theek hai agar:**
- ek message aaye: "Finalize undone — Showroom Manager incentive for Oct 2026 is live again.";
- Showroom Manager tab par ab "✓ Finalized" nahi, uski jagah **"Live · config-driven"** likha ho;
- button **"Finalize & Save"** ho (Re-finalize nahi), aur "Undo finalize" aur "View live" ab na dikhen;
- figures ab live hon, aaj tak ke data se. Ye hataye gaye hisaab se alag ho sakte hain, kyunki live hisaab aaj ka data aur har vyakti ka aaj ka role padhta hai;
- **RSO** tab (aur Floor Manager / Other Staff, agar wo finalize the) par pehle jaisa "✓ Finalized" hi ho: unhe kuch nahi hua;
- **Set Targets → Set Staff Incentive → October 2026** ki "Change history" mein sabse upar ek entry **"Finalize undone"** ho, aapke naam aur reason ke saath, aur "Removed: run, payouts". Usmein hataye gaye har manager ki rakam bhi dikhti hai.

Ab Showroom Manager khud bhi, aur managers bhi, October ka live hisaab dekhte hain. **"Finalize & Save" dobara tab dabana** jab October ka Showroom Manager hisaab band karna ho (aam taur par mahina poora hone ke baad). Wo pehle Finalize ki tarah chalega.

**Agar kuch aur dikhe:**
- Laal line mein `Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized.`: Step 5 (migration) nahi chala. Kuch nahi hata. Server par Step 5 chalao, phir yahan "Undo finalize" dobara dabao (restart nahi chahiye).
- Laal line mein `This month's Showroom Manager incentive is not finalized; there is nothing to undo.`: ye tab pehle hi live hai (shayad kisi aur ne undo kar diya). Page apne aap dobara padh leta hai aur "Finalize & Save" dikhata hai. Kuch karna nahi hai.
- Koi aur error: kuch mat badlo, screenshot bhejo.

**Sirf Showroom Manager tab par Undo karna.** October ke RSO, Floor Manager aur Other Staff tab par jo finalize hai, wo waise hi rahega. Unmein se koi bhi galti se finalize hua ho, to us tab par yahi steps alag se karne honge.

## Publish ke baad, kaam 2: October ko naye Kitty niyam par Save karna

Ye kaam **Admin ya Super admin** login se ho sakta hai.

1. Browser mein page ek baar **refresh** karo. (Publish se pehle ka khula page naye option ko nahi jaanta; neeche "Purana khula page" dekho.)
2. **Set Targets → Set RSO Incentive** kholo aur mahina **October 2026** chuno.
3. **Edit** dabao.
4. **"Kitty — negative cut & periods"** card mein:
   - **"Negative cut basis"** mein **"No cut, carry to next cycle"** chuno.
   - **"Deduct % of negative"** ko mat badlo aur khaali mat karo. Uske neeche ab likha aayega: "Not used: a negative cycle carries to the next". Is niyam mein ye % kuch nahi kaat-ta, par Save ke liye bhara hona chahiye, aur kabhi wapas "Fixed %" par jaane par wahi kaam aayega.
   - **"Kitty periods"** jo hai wahi rehne do. Aapki sheet mein 3 cycle hain. Screen par 3 ho to payout par P1, P2, P3 dikhenge. 1 ho to poora mahina ek hi cycle hai: tab negative mahina ₹0 deta hai, koi cut nahi.
5. Neeche **Save incentive** dabao. "Incentive config saved" aana chahiye. **Jab tak ye Save nahi hota, October purane tareeke par hi rehta hai.**
6. Save ke baad page padhne wale roop mein aata hai. Card mein ye dikhe:
   - "Negative cut basis": **No cut, carry to next cycle**;
   - "Deduct % of negative": wahi % jo pehle tha (jaise 10%);
   - upar ki patti mein "Negative cut" ke tile par **"No cut"** aur uske neeche **"Carry forward"**. Tile par % nahi dikhta; % sirf card ke "Deduct % of negative" mein dikhta hai, jaisa Save hai.

Agar Save par ye error aaye: `"No cut, carry to next cycle" cannot be saved yet: the database update for it has not been applied. Nothing was saved.`, to kuch Save nahi hua. Kaaran: Step 5 (migration) nahi chala. Server par Step 5 chalao aur Save dobara karo (restart nahi chahiye). Koi aur error aaye to screenshot bhejo.

**Dhyan (Super admin se Save karte waqt):** agar October ke "Kitty on bill" hisse mein upar "This month's rule is saved as a multiple of the SLS amount ..." ya "This month's rule is still on the old method ..." wali line dikh rahi hai, to Super admin ka koi bhi Save Kitty on bill ke rule ko bhi upsell % par le aata hai (10-Oct ke teesre publish ka niyam). Ye Save Admin login se karo, ya pehle [PUBLISH_STEPS_2026-10-10c.md](PUBLISH_STEPS_2026-10-10c.md) ka "Publish ke baad" hissa poora kar lo. Admin ka Save Kitty on bill ko nahi chhuta.

### Kaunse mahine is niyam par chalenge

- **October 2026:** Save ke baad se.
- **November aur aage ke mahine:** jab tak kisi mahine ka apna plan Save nahi hota, wo pichhle mahine ka plan follow karta hai, isliye October ka ye niyam bhi us par chalega. Jis mahine ka plan kisi aur option par Save hoga, wo apne option par chalega.
- **Purane mahine (July, August, September):** jis option par Save hain usi par. Unka paisa nahi badalta.
- **Jo mahina Finalize ho chuka hai:** uska Save hua hisaab (snapshot) nahi badalta. Agar October pehle hi Finalize ho chuka hai, to naya niyam uske saved hisaab mein tabhi aayega jab "Re-finalize" dabaya jaye; "View live" mein naya hisaab turant dikhega. Ab ek aur raasta hai: Super admin RSO tab par "Undo finalize" kare (kaam 1 jaise), to October ka RSO hisaab sab ke liye live ho jata hai.

## Save ke baad: ek RSO ko apni sheet se milana

**Sales → Incentive (₹) → October 2026** kholo. Kisi ek RSO ki row kholo aur **"Kitty"** ki line dekho. Kitty periods 3 ho to uske neeche har cycle ki ek line hoti hai: bayein taraf cycle (P1, P2, P3 aur tareekh), beech mein figures, daayin taraf us cycle ki rakam.

Aapke Table 2 ke figures par screen aisi dikhegi:

| Bayein | Beech mein | Daayin |
|---|---|---|
| P1 · 1–10 Oct | target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2 | ₹0 |
| P2 · 11–20 Oct | target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3 | ₹0 |
| P3 · 21–31 Oct | target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value ₹4,000 → slab 3% | ₹120 |

Aur Kitty ki line ke daayin taraf **₹120**. Ek RSO ke asli figures uske apne honge.

**Screen ka kaunsa shabd aapki sheet ka kaunsa column hai:**

| Screen par | Aapki sheet (Table 2) mein |
|---|---|
| target | Target |
| New Value | New Value |
| New Value ke baad bracket ka % (jaise 25%) | sheet mein ye column nahi hai. Ye New Value ÷ Target hai, aur slab isi se chunta hai (aapka jawab). Sheet ka "Ach %" (Final Value ÷ Target, jaise −5%) screen par nahi aata. |
| Old Cycle Premature | Old Cycle Premature |
| PreMature | Current Cycle PreMature Value |
| Final Value | Final Value |
| → slab 3% | Slab |
| daayin taraf ki rakam | Incentive |

**Calculator se kaise milayein (har cycle):**

- **Final Value = New Value − PreMature + Old Cycle Premature.**
- **Old Cycle Premature** = pichhle cycle ki Final Value, agar wo negative thi; warna 0. P1 mein hamesha 0 (pichhle mahine se kuch nahi aata).
- Final Value **negative** ho to rakam ₹0, line ke aakhir mein "→ carried to P2" (ya P3). Aakhri cycle mein "→ not carried (month ends)": wo negative mahine ke saath khatam.
- Final Value **0 ya zyada** ho to rakam = Final Value × slab %. Slab us cycle ke New Value ÷ target (bracket wala %) se chunta hai, October ki Kitty slab se. Agar Kitty ke naam ke paas "−1 slab" ya "+1 slab" likha hai, to gate ne slab ek neeche ya upar kiya hai; ye har cycle par ek saath lagta hai, pehle ki tarah. Sabse neeche wala slab usse neeche nahi jaata.
- **Kitty ki rakam = sab cycle ki rakam ka jod.** Kisi cycle mein "cut" nahi likha hota.
- Kitty ki line mein upar "target ... · achieved ... (..%) · net ..." pehle jaisa hai, par "net" ke aage ab "← paid on this" nahi likha: paisa har cycle ki Final Value par banta hai.
- RSO ka total pehle ki tarah scorecard ke payout % se banta hai. Kitty ki line par jo rakam hai wo scorecard se pehle ki hai.

**Mahine ke beech mein dhyan:** aaj 16-Oct hai. P2 (11–20) chal raha hai aur P3 (21–31) abhi shuru nahi hua, isliye P3 mein abhi New Value ₹0 aur PreMature ₹0 dikhega. Agar P2 ki Final Value abhi negative hai, to wo P3 mein "Old Cycle Premature" ban kar dikhegi aur P3 ki line "→ not carried (month ends)" kahegi. Ye chalta hisaab hai: P3 mein business aane par badlega. Mahina khatam hone par jo negative bachega, sirf wahi khatam hoga.

**"Download CSV":** Kitty ka column Kitty ki kul rakam dikhata hai (Table 2 par 120). Cut ka koi column nahi hai.

**Agar kisi RSO ki line aapki sheet se na mile:** kuch mat badlo. Us RSO ki row ka screenshot (Kitty ki cycle wali line ke saath) aur sheet ki wahi line bhejo. Pehle ye dekh lo ki sheet ki New Value aur PreMature usi cycle ki tareekh (1–10, 11–20, 21–31) ki hain.

**Agar Kitty ki line mein cycle (P1, P2, P3) nahi dikh rahe:** "Kitty periods" 1 hai. Tab poora mahina ek cycle hai: negative mahina ₹0, koi cut nahi, aur positive mahina pehle ki tarah. Agar line ke neeche "Period data is syncing — showing the monthly figure for now ..." likha hai, to cycle wala hisaab agle sync par apne aap aa jayega; tab tak bhi negative mahina ₹0 hai, koi cut nahi.

**Purana khula page:**
- **Set RSO Incentive:** jo page publish se pehle khula tha, wo naye option ko nahi jaanta. Usmein October "Fixed % (below)" dikhega. Par us page ka Save October ko chupke se "Fixed %" par wapas **nahi** le ja sakta: jis mahine ka option (us mahine ka apna Save plan, warna pichhle mahine ka plan) "No cut, carry to next cycle" hai, us par purane page ka Save mana ho jata hai. Screen par "Load the saved configuration before saving." aayega aur kuch bhi Save nahi hoga. Ilaaj: page refresh karo, apna badlav dobara karo aur Save karo. Jo mahina "Fixed %" ya "Previous period's slab %" par hai, us par purana page pehle jaisa Save karta hai. Naye (refresh kiye) page se carry wale mahine ko wapas "Fixed %" par le jaana ho to wo aam tareeke se ho jata hai. Phir bhi publish ke baad har khula Set RSO Incentive page (har computer aur phone par) refresh kar lo, taaki ye error aaye hi nahi.
- **Incentive (₹):** purana khula page naye mahine ko purane shabdon mein dikhata hai (negative cycle par "cut −₹0") jab tak refresh na karo. Rakam usmein bhi sahi hoti hai. Usmein **"Undo finalize" button bhi nahi hota**: refresh karo. Kisi aur computer par pehle se khula page undo ke baad bhi purana saved hisaab dikha sakta hai, jab tak "Refresh" na dabaya jaye ya page refresh na ho.
- **Phone ki app (Android):** alag se install ki hui app mein purani screen tab tak rahegi jab tak nayi app (APK) install nahi hoti. Wo bhi purana page hai: carry wale mahine par usse Save karne par "Load the saved configuration before saving." aayega aur kuch Save nahi hoga. Aisa mahina browser se Save karo. Usmein "Undo finalize" bhi nahi hai: undo browser se karo. Browser se kholne par ye dikkat nahi hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai.

**Is publish ki ek khaas baat:** agar October "No cut, carry to next cycle" par Save ho chuka ho aur uske baad purane code par wapas jaana pade, to pehle zaroor poochho. Purana code is option ko nahi jaanta: wo October ko "Fixed %" maan kar har negative cycle par Deduct % ka cut phir se lagayega (aapke Table 1 jaisa, −₹300 wala hisaab). Database ki chaudi jaanch purane code ko koi dikkat nahi deti. Ye purana code padh kar likha hai, chala kar nahi dekha gaya.

**Undo finalize ke baad wapas jaana pade to:**
- Jo tab undo ho chuka hai, wo purane code par bhi live hi rahega (saved hisaab hat chuka hai), aur purane code se "Finalize & Save" pehle ki tarah chalega (purana code padh kar likha hai, chala kar nahi dekha). Purane code mein "Undo finalize" button nahi hai.
- Purane code ki Change history mein undo ki entry "Finalize undone" ki jagah seedha `unfinalize` likhi dikhegi. Hisaab wahi rehta hai.
- **Wapas jaane ke baad `npm run migrate` mat chalana**, jab ek bhi undo ho chuka ho. Purane code ki `2026_09_20_entity_change_events.sql` mein `unfinalize` nahi hai, isliye wo `✗ Migration failed` par ruk jayegi. (Laptop par nakli database par dekha: wo file apna badlav wapas le leti hai aur chaudi jaanch bani rehti hai, isliye app chalta rehta hai; asli database par nahi dekha.) Upar wale "wapas jaana" tareeke mein migrate nahi chalta.

## Record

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
| Kaam 1: October Showroom Manager "Undo finalize" (Super admin) | | abhi baaki | |
| Kaam 2: October "No cut, carry to next cycle" Save | | abhi baaki | |
| Save ke baad: ek RSO sheet se milaya | | abhi baaki | |
