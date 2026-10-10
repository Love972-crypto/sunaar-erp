# Publish karne ke steps: 10-Oct-2026 (doosra publish)

Is publish mein: **"Kitty on bill" ka niyam badla hai.** Aapne Payment-Wise Collection ki report dikha kar kaha tha: "50000 ka sls h to 100000 ya usse jyada ka bill amount hona chaiye". Ab bill par ₹25 / ₹50 / ₹100 tab banta hai jab **bill ka amount (report ka column Invoice_Amt), us bill par SLS se bhare gaye paise (report ka column SLS) ke double ya usse zyada ho**. Dono rakam Payment-Wise Collection se aati hain. Bill Gold Plain hai, Diamond hai ya Antique, aur use kis RSO ne becha, ye pehle ki tarah sales data (tag-wise sales) se aata hai, usi invoice number se. Baaki sab pehle jaisa hai: ₹25 / ₹50 / ₹100, "Which rate a bill gets" ki table, aur bill ke RSO mein barabar batwara.

Screen par "Min Kitty share %" aur "Bill value from" ki jagah ab ek hi khana hai: **"Min bill ÷ SLS"**, jismein 2 bhara hota hai. 2 ka matlab: bill ka amount, SLS ka double ya usse zyada.

**Publish se apne aap kuch nahi badlega.** Jo rule abhi Save hai, wo publish ke baad bhi purane tareeke par hi chalega (SLS discount + Draw discount, bill ka 50% ya zyada), bilkul aaj jaisa, jab tak Super admin screen par Edit daba kar Save nahi karta. Ye kaam neeche "Publish ke baad" mein hai.

**Is baar bhi database ka koi badlav nahi hai**, isliye backup aur migration ki zaroorat nahi. Koi nayi table ya column nahi bana: Payment-Wise Collection ka data app pehle se apne paas rakhta hai, aur naya niyam wahin Save hota hai jahan "Kitty on bill" ka rule pehle se Save hota hai. Web (screen) aur backend (RSO incentive ka hisaab) dono badle hain, isliye Step 7 ka restart zaroori hai. Bas ek shart hai: aaj subah ka publish (10-Oct ka, commit `5c6769d`) server par ho chuka ho. Step 0 yahi dekhta hai. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai. Asli data mein se sirf aapki bheji report ki 10 line (CHK, 02-Oct) dekhi gayi hain, wo bhi tasveer mein. Asli data par pehli jaanch aap neeche "Save ke baad" wale hisse mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Laptop par: code GitHub par bhejna

```
git add -A
```
```
git commit -m "Kitty on bill by upsell: bill at least N times the SLS amount paid (Payment-Wise Collection), rate and RSOs from the sale lines" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.
Commit wali command jaisi hai waisi hi chalao. Usmein "N" aise hi likha rehna hai: wo sirf is kaam ka naam hai, usmein kuch badalna nahi hai.

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna)
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list
```
**Theek hai agar:** pehli line mein `5c6769d` ho (aaj subah ka "Kitty on bill: option..." wala commit), `git status` kuch na dikhaye, aur `sunaar-erp-api` `online` ho.
**Agar pehli line mein `5c6769d` nahi hai:**
- **`86e945a` hai** (09-Oct ka RSO incentive wala commit): matlab aaj subah ka publish server par nahi hua tha. Koi baat nahi, isi file ke steps aage chalao. Us kaam mein bhi database ka koi badlav nahi tha, aur Step 3 ka pull dono kaam ek saath le aayega.
- **Koi aur purana commit hai:** ruk jao. Pehle [PUBLISH_STEPS_2026-10-09.md](PUBLISH_STEPS_2026-10-09.md) ka "Server par" wala hissa poora karo (usmein backup aur migration hain). Wo pull is naye kaam ko bhi le aayega, isliye us file ke Step 3 mein aakhri line mein "Kitty on bill by upsell: bill at least N times the SLS amount paid..." dikhega; ye theek hai. Phir yahan Step 8 se check karna.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "Kitty on bill by upsell: bill at least N times the SLS amount paid..." aaye.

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
- Super admin login se Set Targets → Set RSO Incentive kholo aur mahina October 2026 chuno. "Kitty on bill" hisse mein upar ye line dikhe: "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving." Iska matlab: is mahine ka rule abhi purane tareeke par hai, aur Super admin ke Edit karke Save karne par naye tareeke par aayega. Ye sahi hai: Save hua rule tab tak purane tareeke par hi rehta hai jab tak aap Edit karke dobara Save nahi karte.
- Agar ye line nahi dikh rahi, to page ek baar refresh karo (phone ki app ho to browser se kholo). Phir bhi na dikhe to ruk jao aur screenshot bhejo.
- Sales → Incentive (₹) → October 2026 pehle jaisa khule. Publish se koi rakam apne aap nahi badalti.

## Publish ke baad: October ko naye tareeke par lana

Ye kaam **Super admin** login se karna hai. Admin login se "Kitty on bill" wala hissa nahi badalta.

1. Browser mein page ek baar **refresh** karo.
2. **Set Targets → Set RSO Incentive** kholo aur mahina **October 2026** chuno. "Kitty on bill" hisse mein purane tareeke wali line dikhegi ("This month's rule is still on the old method ..."). Agar ye line nahi hai aur wahan "Min bill ÷ SLS" likha hai, to October pehle se naye tareeke par Save hai; tab neeche ke step 3 se 6 sirf dekh lene ke liye hain.
3. **Edit** dabao. Ab "Kitty on bill" ke form mein "Min Kitty share %" aur "Bill value from" nahi honge. Unki jagah **"Min bill ÷ SLS"** hoga, aur usmein **2** bhara hoga. Dekh lo ki 2 hi hai. Edit dabate hi upar "Unsaved changes" likha aa jayega, bina kuch type kiye. Ye sahi hai: form ne rule ko naye tareeke par kar diya hai, aur Save karne par wahi Save hoga. Agar Edit ke baad bhi "Min Kitty share %" dikh raha hai to ruk jao: wo purana page hai, pehle refresh karo.
4. **"Rule"** ko **On** karo, agar bill par paisa dena hai. 10-Oct ki subah aapki screen par Rule Off tha. Rule Off rahe to kisi bill par paisa nahi banta.
5. **"Which rate a bill gets"** ki teen line dekh lo, aur jaisi chahiye waisi set karo. 10-Oct ki subah aapki screen par ye teen line us table se alag thi jo aapne 9-Oct ko batayi thi:

   | Items on the bill | 10-Oct ki subah screen par | 9-Oct ko aapne bataya tha |
   |---|---|---|
   | Diamond + Antique | Antique · ₹50 | Diamond |
   | Gold Plain + Antique | Gold Plain · ₹25 | Antique |
   | Gold Plain + Diamond + Antique | Gold Plain · ₹25 | Antique |

   Jo screen par Save hota hai, paisa usi se banta hai.
6. Neeche **Save incentive** dabao. "Incentive config saved" aana chahiye. **Jab tak ye Save nahi hota, October purane tareeke par hi chalta hai.**

**Dhyan:** October jab tak purane tareeke par hai, is page par Super admin ka koi bhi Save use naye tareeke par le aata hai, chahe Save sirf slab badalne ke liye ho. Agar Edit daba diya hai aur abhi Save nahi karna, to Cancel dabao aur phir "Discard changes". Tab Save hua rule jaisa tha waisa hi rehta hai.

## Save ke baad: aap kya check kar sakte hain

**Set RSO Incentive par (October 2026):**

- Purane tareeke wali line ("This month's rule is still on the old method ...") ab na dikhe.
- "Kitty on bill" hisse mein ye line ho: "A bill earns a flat amount when its invoice amount is 2 times the SLS amount paid on it, or more."
- Upar ki patti mein "Kitty on bill: On" ho, aur uske neeche "Bill ≥ 2 × SLS".
- "Min bill ÷ SLS" mein 2 likha ho.

**Sales → Incentive (₹) par (October 2026):** aapki bheji 10 line (CHK, 02-Oct) se.

RSO ki row kholo, aur usmein "Kitty on bill" ke neeche "Bill-wise list" kholo. Har bill ki do line hoti hain: pehli mein bill ka number, showroom aur tareekh ("Bill 6851 · CHK · 2 Oct"), doosri mein rakam, aur daayin taraf RSO ko mila paisa. Ye 6 bill in list mein hone chahiye:

| Invoice | Kis RSO ki list mein | Bill ki doosri line ki shuruaat |
|---|---|---|
| 6851 | RENU VERMA-177 | bill ₹84,930 · SLS ₹40,000 (2.12 times) |
| 6887 | RENU VERMA-177 | bill ₹2,99,681 · SLS ₹54,000 (5.54 times) |
| 6894 | RENU VERMA-177 | bill ₹1,19,284 · SLS ₹16,000 (7.45 times) |
| 6877 | MONIKA MEHTA-164 | bill ₹3,85,451 · SLS ₹32,000 (12.04 times) |
| 6892 | ASHOK KUMAR-175 | bill ₹1,15,179 · SLS ₹48,000 (2.39 times) |
| 6911 | POONAM-158 | bill ₹82,489 · SLS ₹40,000 (2.06 times) |

- **Ye 4 bill kisi bhi list mein na hon:** 6874, 6875, 6881 aur 6895. Inmein bill ka amount, SLS ke double se kam hai (jaise 6874: bill 54,321 aur SLS bhi 54,321).
- "(2.12 times)" ka matlab: bill ka amount, SLS ka 2.12 guna hai. Ye number kaat kar dikhaya jata hai, upar ki taraf gol nahi hota: 6892 mein 2.39 hi dikhega, 2.4 nahi.
- **Paisa (₹25 / ₹50 / ₹100) bill ki category se banta hai**, aur category sales data se aati hai: Gold Plain, Diamond ya Antique, aur mile-jule bill ke liye "Which rate a bill gets" ki table. Isliye line ke aakhir mein jo likha hai ("Gold Plain → Gold Plain" jaisa) aur paisa, us bill ke item ke hisaab se hoga. Ek bill par do RSO hon to line mein "₹25 split between 2 RSOs" jaisa likha hoga, aur paisa aadha hoga.
- **RSO bhi sales data se aata hai**, Payment-Wise Collection ke "Rso_name" se nahi. Aam taur par dono jagah ek hi naam hota hai; agar sales data mein us bill par koi aur RSO hai, to bill usi ki list mein hoga.
- Us RSO ki list mein October ke aur bill bhi honge. Ye 6 bill unhi ke beech mein milenge.
- Ye tabhi milega jab us RSO ki is mahine is page par RSO wali row ho.
- Aaj subah wala draw bill (bill ka amount 10,336, SLS se 10,000) ab kisi list mein nahi hoga: 10,336, 20,000 se kam hai. Ye sahi hai.

**Agar in 6 mein se koi bill us RSO ki list mein nahi milta:** kuch mat badlo. Invoice number aur showroom likh kar bhejo (jaise "6892, CHK"), saath mein us RSO ki row ka screenshot. Ho sakta hai us bill ki sales wali line ya payment wali line app mein abhi tak aayi na ho, ya sales data mein us bill par kisi aur RSO ka naam ho.

**Agar un 4 mein se koi bill kisi list mein dikhe:** us line ka screenshot bhejo. Line mein likha "bill ₹…" aur "SLS ₹…" bata dega ki app ne kaunsi rakam padhi hai.

**Agar har RSO par "no qualifying bill" aaye:** kuch mat badlo. Pehle Set RSO Incentive par October mein ye do baatein dekh lo: Rule **On** hai, aur "Min bill ÷ SLS" mein 2 likha hai. Phir bhi aaye to screenshot bhejo: Set RSO Incentive ka "Kitty on bill" hissa, aur kisi ek RSO ki row. Ye asli data par abhi jaancha nahi gaya hai.

**Purana khula page:** jo page publish se pehle khula tha, wo naya tareeka nahi jaanta. October naye tareeke par Save hone ke baad aise purane page se Save karne par "Load the saved configuration before saving." aata hai aur kuch Save nahi hota. Page refresh karke dobara karo. Incentive (₹) ka purana khula page October ko purane shabdon mein dikhata hai jab tak use refresh na karo; paisa usmein bhi sahi hota hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai; wapas jaana sirf poochh kar.

**Is publish ki ek khaas baat:** agar October ka rule naye tareeke par Save ho chuka ho aur uske baad purane code par wapas jaana pade, to pehle zaroor poochho. Purana code naye tareeke ko nahi jaanta: wo us mahine ka RSO incentive dikhane se mana kar deta hai. Galat paisa nahi banta, par us mahine ka hisaab tab tak nahi dikhta. Ye laptop par dekha gaya hai, server par nahi.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–8 | | abhi baaki | |
| Edit, "Min bill ÷ SLS" = 2, Rule On, Save | | abhi baaki | |
| Save ke baad check (10 bill) | | abhi baaki | |
