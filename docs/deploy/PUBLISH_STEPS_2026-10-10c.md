# Publish karne ke steps: 10-Oct-2026 (teesra publish)

Is publish mein **"Kitty on bill" ki do baatein** hain. Dono aapke 10-Oct dopahar ke message se hain.

1. **Niyam ab aapke formule mein likha hai: upsell %.** Aapne likha tha: "(Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100 wala". Ab screen par, Save mein aur hisaab mein yahi hai: **upsell % = (Invoice_Amt − SLS) ÷ Invoice_Amt**. Bill par ₹25 / ₹50 / ₹100 tab banta hai jab ye upsell % mahine ke **"Min upsell %"** (50) ke barabar ya usse zyada ho. Invoice_Amt aur SLS dono Payment-Wise Collection se aate hain, pehle ki tarah.
2. **Bill ki pehchaan ab showroom code + bill number hai.** Aapne likha tha: "bill number or showroom code ko mila k ek unique id bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi". Ab payment wali line aur sales wali line isi jodi se milti hain. CHK ka bill 6085 aur DLK ka bill 6085 do alag bill hain: har ek apni rakam par jaancha jata hai, aur paisa usi ke RSO ko jata hai.

**50% par wahi bill aate hain jo "double ya usse zyada" par aate the.** (Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50% aur Invoice_Amt ≥ 2 × SLS ek hi jaanch hai. Isliye pehli baat se kisi ka paisa nahi badalta: aapki 10 line mein wahi 6 bill aate hain. Bas screen par "Min bill ÷ SLS" = 2 ki jagah ab **"Min upsell %"** = 50 likha hai, aur bill ki line mein "(2.12 times)" ki jagah "(upsell 52.9%)". Baaki sab pehle jaisa hai: ₹25 / ₹50 / ₹100, "Which rate a bill gets" ki table, aur bill ke RSO mein barabar batwara. Jis bill par SLS ki rakam hi nahi hai, wo pehle ki tarah nahi gina jata. Sirf formule se dekhein to aisa bill 100% aata, par ye niyam SLS wale bill ke liye hi hai.

**Publish se Save hua rule apne aap nahi badalta.** Jo rule abhi Save hai, wo publish ke baad bhi waisa hi rehta hai, apne purane shabdon ke saath, jab tak Super admin screen par Edit daba kar Save nahi karta. Ye kaam neeche "Publish ke baad" mein hai.

**Ek baat publish hote hi lagu hoti hai, bina Save ke:** bill ki nayi pehchaan (showroom code + bill number). Ye tab hota hai jab October ka rule "Bill ≥ 2 × SLS" par Save hai (aaj dopahar wala tareeka). Jis bill ki payment wali line aur sales wali line dono par app showroom pehchan chuka hai, usmein kuch nahi badalta. Jis bill ki kisi line par app showroom nahi pehchan paya tha aur line par sirf code likha tha, wo line ab apne showroom ke usi number wale bill se mil jaati hai. Asli data mein aisi line hain ya nahi, ye dekha nahi gaya. Agar October abhi purane tareeke par Save hai (SLS discount + Draw discount, bill ka 50% ya zyada), to publish se uske hisaab mein kuch nahi badalta.

**Is baar bhi database ka koi badlav nahi hai**, isliye backup aur migration ki zaroorat nahi. Koi nayi table ya column nahi bana, aur koi migration nahi hai: "Min upsell %" wahin Save hota hai jahan "Kitty on bill" ka rule pehle se Save hota hai, aur showroom ka code app ke paas pehle se hai. Web (screen) aur backend (RSO incentive ka hisaab) dono badle hain, isliye Step 7 ka restart zaroori hai. Bas ek shart hai: aaj dopahar ka publish (10-Oct ka doosra publish, commit `faca49e`) server par ho chuka ho. Step 0 yahi dekhta hai. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai. Asli data par kuch bhi nahi jaancha gaya. Asli data mein se sirf aapki bheji report ki 10 line (CHK, 02-Oct) dekhi gayi hain, wo bhi tasveer mein; test mein ve nakli bill ki tarah bhari gayi hain. Asli data par pehli jaanch aap neeche "Save ke baad" wale hisse mein karenge.

**CHK ka bill 6802:** aapne poochha tha ki ye bill list mein kyon nahi gaya. Iska kaaran abhi pata nahi hai: asli data nahi dekha gaya, aur us bill ki report wali line bhi nahi dekhi gayi. Ye publish us bill ka pakka ilaaj nahi hai. Publish aur Save ke baad bhi wo list mein na ho, to neeche "Save ke baad" mein likhe do screenshot bhejo.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Laptop par: code GitHub par bhejna

```
git add -A
```
```
git commit -m "Kitty on bill: rule as upsell % ((Invoice_Amt - SLS) / Invoice_Amt at least N%), a bill is one showroom code + bill number" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.
Commit wali command jaisi hai waisi hi chalao. Usmein "N%" aise hi likha rehna hai: wo sirf is kaam ka naam hai, usmein kuch badalna nahi hai.

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna)
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list
```
**Theek hai agar:** pehli line mein `faca49e` ho (aaj dopahar ka "Kitty on bill by upsell..." wala commit), `git status` kuch na dikhaye, aur `sunaar-erp-api` `online` ho.
**Agar pehli line mein `faca49e` nahi hai:**
- **`5c6769d` hai** (aaj subah ka "Kitty on bill: option..." wala commit): matlab aaj dopahar ka publish server par nahi hua tha. Koi baat nahi, isi file ke steps aage chalao. Us kaam mein bhi database ka koi badlav nahi tha, aur Step 3 ka pull dono kaam ek saath le aayega.
- **`86e945a` hai** (09-Oct ka RSO incentive wala commit): matlab aaj ke dono publish server par nahi hue the. Tab bhi isi file ke steps aage chalao. Un dono kaam mein bhi database ka koi badlav nahi tha, aur Step 3 ka pull teeno kaam ek saath le aayega.
- **Koi aur purana commit hai:** ruk jao. Pehle [PUBLISH_STEPS_2026-10-09.md](PUBLISH_STEPS_2026-10-09.md) ka "Server par" wala hissa poora karo (usmein backup aur migration hain). Wo pull is naye kaam ko bhi le aayega, isliye us file ke Step 3 mein aakhri line mein "Kitty on bill: rule as upsell % ((Invoice_Amt - SLS) / Invoice_Amt at least N%)..." dikhega; ye theek hai. Phir yahan Step 8 se check karna.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "Kitty on bill: rule as upsell % ((Invoice_Amt - SLS) / Invoice_Amt at least N%)..." aaye.

### Step 6: naya web app banana (build)
```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```
**Theek hai agar:** `✓ built in ...` aaye, aur aakhir mein `dist-new/index.html` likha aaye.

### Step 7: naya web chalu karna (5–10 second)
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```
**Theek hai agar:** `Sirf purane dist me: kuch nahi` aaye, `sunaar-erp-api` `online` dikhe, aur logs mein baar-baar koi error na ho.

### Step 8: app check karna
- Browser mein app ka page ek baar refresh karo. Home aur Sales Dashboard pehle jaise khulen.
- Super admin login se Set Targets → Set RSO Incentive kholo aur mahina October 2026 chuno. "Kitty on bill" hisse ke neeche "How Kitty on bill works" par click karo. Usmein ye likha ho: "Its upsell % is (Invoice_Amt − SLS) ÷ Invoice_Amt". Ye naye version ki pehchaan hai.
- Usi hisse mein upar ek line dikhegi. Kaunsi, ye is par hai ki October abhi kaise Save hai:
  - October "Bill ≥ 2 × SLS" par Save hai (aaj dopahar wala tareeka): "This month's rule is saved as a multiple of the SLS amount (bill ≥ 2 × SLS). A Super admin stores it as an upsell % by opening Edit and saving."
  - October abhi purane tareeke par Save hai (SLS discount + Draw discount): "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving."

  Dono ka matlab ek hi hai: rule abhi waisa hi hai jaisa Save tha, aur Super admin ke Edit karke Save karne par upsell % par aayega. Ye sahi hai.
- Agar "How Kitty on bill works" mein ye formula nahi dikh raha, to page ek baar refresh karo (phone ki app ho to browser se kholo). Phir bhi na dikhe to ruk jao aur screenshot bhejo.
- Sales → Incentive (₹) → October 2026 pehle jaisa khule. Publish se Save hua rule nahi badalta. Agar October "Bill ≥ 2 × SLS" par Save hai, to bill ki nayi pehchaan isi waqt se lagu hai (upar "Ek baat publish hote hi lagu hoti hai" dekho).

## Publish ke baad: October ka rule upsell % par Save karna

Ye kaam **Super admin** login se karna hai. Admin login se "Kitty on bill" wala hissa nahi badalta.

1. Browser mein page ek baar **refresh** karo.
2. **Set Targets → Set RSO Incentive** kholo aur mahina **October 2026** chuno. "Kitty on bill" hisse mein upar Step 8 wali do line mein se ek dikhegi ("This month's rule is saved as a multiple ..." ya "This month's rule is still on the old method ..."). Agar inmein se koi line nahi hai aur wahan "Min upsell %" likha hai, to October pehle se upsell % par Save hai; tab neeche ke step 3 se 6 sirf dekh lene ke liye hain.
3. **Edit** dabao. Ab "Kitty on bill" ke form mein "Min bill ÷ SLS" nahi hoga. Uski jagah **"Min upsell %"** hoga, uske neeche "(Invoice_Amt − SLS) ÷ Invoice_Amt" likha hoga, aur usmein **50** bhara hoga. Dekh lo ki 50 hi hai. Edit dabate hi upar "Unsaved changes" likha aa jayega, bina kuch type kiye. Ye sahi hai: form ne rule ko upsell % par kar diya hai, aur Save karne par wahi Save hoga. Agar "Min upsell %" ka khana khaali hai, to usmein 50 type karo. Khaali tab hota hai jab pehle "Min bill ÷ SLS" mein 2 ke alawa koi aur number Save tha: app us number ko khud % mein nahi badalta. Agar Edit ke baad bhi "Min bill ÷ SLS" dikh raha hai to ruk jao: wo purana page hai, pehle refresh karo.
4. **"Rule"** ko **On** karo, agar bill par paisa dena hai. Form mein wahi dikhega jo abhi Save hai. Rule Off rahe to kisi bill par paisa nahi banta.
5. **"Which rate a bill gets"** ki teen line dekh lo, aur jaisi chahiye waisi set karo. 10-Oct ki subah aapki screen par ye teen line us table se alag thi jo aapne 9-Oct ko batayi thi:

   | Items on the bill | 10-Oct ki subah screen par | 9-Oct ko aapne bataya tha |
   |---|---|---|
   | Diamond + Antique | Antique · ₹50 | Diamond |
   | Gold Plain + Antique | Gold Plain · ₹25 | Antique |
   | Gold Plain + Diamond + Antique | Gold Plain · ₹25 | Antique |

   Jo screen par Save hota hai, paisa usi se banta hai.
6. Neeche **Save incentive** dabao. "Incentive config saved" aana chahiye. **Jab tak ye Save nahi hota, October ka rule waisa hi rehta hai jaisa abhi Save hai.**

**Dhyan:** October ka rule jab tak upsell % par Save nahi hai, is page par Super admin ka koi bhi Save use upsell % par le aata hai, chahe Save sirf slab badalne ke liye ho. Agar Edit daba diya hai aur abhi Save nahi karna, to Cancel dabao aur phir "Discard changes". Tab Save hua rule jaisa tha waisa hi rehta hai.

## Save ke baad: aap kya check kar sakte hain

**Set RSO Incentive par (October 2026):**

- Step 8 wali line ("This month's rule is saved as a multiple ..." ya "This month's rule is still on the old method ...") ab na dikhe.
- "Kitty on bill" hisse mein ye line ho: "A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more."
- Upar ki patti mein "Kitty on bill: On" ho, aur uske neeche "Upsell ≥ 50%".
- "Min upsell %" mein 50% likha ho.

**Sales → Incentive (₹) par (October 2026):** aapki bheji 10 line (CHK, 02-Oct) se.

RSO ki row kholo, aur usmein "Kitty on bill" ke neeche "Bill-wise list" kholo. Har bill ki do line hoti hain: pehli mein bill ka number, showroom aur tareekh ("Bill 6851 · CHK · 2 Oct"), doosri mein rakam, aur daayin taraf RSO ko mila paisa. Ye 6 bill in list mein hone chahiye:

| Invoice | Kis RSO ki list mein | Bill ki doosri line ki shuruaat |
|---|---|---|
| 6851 | RENU VERMA-177 | bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) |
| 6887 | RENU VERMA-177 | bill ₹2,99,681 · SLS ₹54,000 (upsell 81.98%) |
| 6894 | RENU VERMA-177 | bill ₹1,19,284 · SLS ₹16,000 (upsell 86.58%) |
| 6877 | MONIKA MEHTA-164 | bill ₹3,85,451 · SLS ₹32,000 (upsell 91.69%) |
| 6892 | ASHOK KUMAR-175 | bill ₹1,15,179 · SLS ₹48,000 (upsell 58.32%) |
| 6911 | POONAM-158 | bill ₹82,489 · SLS ₹40,000 (upsell 51.5%) |

- **Ye 4 bill kisi bhi list mein na hon:** 6874, 6875, 6881 aur 6895. Inmein upsell 50% se kam hai (jaise 6874: bill 54,321 aur SLS bhi 54,321, to upsell 0%).
- "(upsell 52.9%)" ka matlab: bill ke amount mein se SLS hata kar jo bacha, wo bill ka 52.9% hai, yaani (84,930 − 40,000) ÷ 84,930. Ye number kaat kar dikhaya jata hai, upar ki taraf gol nahi hota: 6877 mein 91.69 hi dikhega, 91.7 nahi.
- **Paisa (₹25 / ₹50 / ₹100) bill ki category se banta hai**, aur category sales data se aati hai: Gold Plain, Diamond ya Antique, aur mile-jule bill ke liye "Which rate a bill gets" ki table. Isliye line ke aakhir mein jo likha hai ("Gold Plain → Gold Plain" jaisa) aur paisa, us bill ke item ke hisaab se hoga. Ek bill par do RSO hon to line mein "₹25 split between 2 RSOs" jaisa likha hoga, aur paisa aadha hoga.
- **RSO bhi sales data se aata hai**, Payment-Wise Collection ke "Rso_name" se nahi. Aam taur par dono jagah ek hi naam hota hai; agar sales data mein us bill par koi aur RSO hai, to bill usi ki list mein hoga.
- Us RSO ki list mein October ke aur bill bhi honge. Ye 6 bill unhi ke beech mein milenge.
- Ye tabhi milega jab us RSO ki is mahine is page par RSO wali row ho.
- 10-Oct ki subah wala draw bill (bill ka amount 10,336, SLS se 10,000) kisi list mein nahi hoga: uska upsell sirf 3.25% hai. Ye sahi hai.

**Agar in 6 mein se koi bill us RSO ki list mein nahi milta:** kuch mat badlo. Invoice number aur showroom likh kar bhejo (jaise "6892, CHK"), saath mein us RSO ki row ka screenshot. Ho sakta hai us bill ki sales wali line ya payment wali line app mein abhi tak aayi na ho, ya sales data mein us bill par kisi aur RSO ka naam ho.

**Agar un 4 mein se koi bill kisi list mein dikhe:** us line ka screenshot bhejo. Line mein likha "bill ₹…" aur "SLS ₹…" bata dega ki app ne kaunsi rakam padhi hai.

**Agar har RSO par "no qualifying bill" aaye:** kuch mat badlo. Pehle Set RSO Incentive par October mein ye do baatein dekh lo: Rule **On** hai, aur "Min upsell %" mein 50% likha hai. Phir bhi aaye to screenshot bhejo: Set RSO Incentive ka "Kitty on bill" hissa, aur kisi ek RSO ki row. Ye asli data par abhi jaancha nahi gaya hai.

**CHK ka bill 6802:** wo list mein kyon nahi gaya, iska kaaran abhi pata nahi hai, aur ye publish uska pakka ilaaj nahi hai. Agar Save ke baad bhi wo us RSO ki list mein na ho, to kuch mat badlo aur ye do screenshot bhejo: Payment-Wise Collection report mein CHK 6802 ki row, aur Tag Wise Sales Details report mein CHK 6802 ki line. Kaaran unhi se pata chalega.

**Purana khula page:** jo page publish se pehle khula tha, wo "Min upsell %" ko nahi jaanta. October upsell % par Save hone ke baad aise purane page se Save karne par ya to "Load the saved configuration before saving." aata hai, ya "Min bill ÷ SLS" ke khane par number bharne ko kaha jata hai. Dono mein kuch Save nahi hota. Dono ka ilaaj ek hi hai: page refresh karke dobara karo. Incentive (₹) ka purana khula page October ko purane shabdon mein dikhata hai jab tak use refresh na karo; paisa usmein bhi sahi hota hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai; wapas jaana sirf poochh kar.

**Is publish ki ek khaas baat:** agar October ka rule upsell % par Save ho chuka ho aur uske baad purane code par wapas jaana pade, to pehle zaroor poochho. Purana code "Min upsell %" ko nahi jaanta: Rule On ho to wo us mahine ka RSO incentive dikhane se mana kar deta hai. Galat paisa nahi banta, par us mahine ka hisaab tab tak nahi dikhta. Ye laptop par nakli data par chala kar dekha gaya hai, server par nahi.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–8 | | abhi baaki | |
| Edit, "Min upsell %" = 50, Rule On, Save | | abhi baaki | |
| Save ke baad check (10 bill) | | abhi baaki | |
