# Publish karne ke steps: 10-Oct-2026

Is publish mein: **"Kitty on bill" mein ek naya option, "Bill value from"**. Bill par Kitty (SLS discount + Draw discount) ko jis rakam ke 50% tak pahunchna hai, wo rakam ab screen par chuni ja sakti hai: bill ka **MRP with tax** (discount se pehle ki rakam, report ka column MRPWITHTAX), ya bill ka **Final price with tax** (discount ke baad ki rakam, report ka column FINALSALEPRICEWITHTAX). Ye option mahine ke rule ke saath Save hota hai, aur ise sirf Super admin badal sakta hai. Baaki sab pehle jaisa hai: SLS discount + Draw discount, 50%, ₹25 / ₹50 / ₹100, "Which rate a bill gets" ki table, aur bill ke RSO mein barabar batwara.

**Publish se apne aap kuch nahi badlega.** Jo rule abhi Save hai, wo publish ke baad bhi Final price par hi chalega, bilkul aaj jaisa, jab tak Super admin screen par "MRP with tax" chun kar Save nahi karta. Ye kaam neeche "Publish ke baad" mein hai.

**Is baar database ka koi badlav nahi hai**, isliye backup aur migration ki zaroorat nahi. Koi nayi table ya column nahi bana: MRPWITHTAX sales data ke saath pehle se aata hai, aur naya option wahin Save hota hai jahan "Kitty on bill" ka rule pehle se Save hota hai. Web (screen) aur backend (RSO incentive ka hisaab) dono badle hain, isliye Step 7 ka restart zaroori hai. Bas ek shart hai: kal ka publish (09-Oct ka, commit `86e945a`) server par ho chuka ho. Step 0 yahi dekhta hai. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai. Asli data mein se sirf aapke bheje do bill aur report ki ek line dekhi gayi hai. Asli data par pehli jaanch aap neeche "Save ke baad" wale hisse mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Laptop par: code GitHub par bhejna

```
git add -A
```
```
git commit -m "Kitty on bill: option for what the 50% is measured on, MRP with tax (MRPWITHTAX) or final sale price with tax" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna)
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list
```
**Theek hai agar:** pehli line mein `86e945a` ho (kal ka RSO incentive wala commit), `git status` kuch na dikhaye, aur `sunaar-erp-api` `online` ho.
**Agar pehli line mein `86e945a` nahi hai** (koi purana commit hai), to ruk jao: pehle [PUBLISH_STEPS_2026-10-09.md](PUBLISH_STEPS_2026-10-09.md) ka "Server par" wala hissa poora karo (usmein backup aur migration hain). Wo pull is naye kaam ko bhi le aayega, isliye us file ke Step 3 mein aakhri line mein "Kitty on bill: option for what the 50% is measured on..." dikhega; ye theek hai. Phir yahan Step 8 se check karna.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "Kitty on bill: option for what the 50% is measured on..." aaye.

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
- Super admin login se Set Targets → Set RSO Incentive kholo aur mahina October 2026 chuno. "Kitty on bill" hisse mein, "Min Kitty share %" ke baad, ek nayi line "Bill value from" dikhe, aur usmein "Final price with tax" likha ho. Ye sahi hai: Save hua rule tab tak Final price par hi rehta hai jab tak aap use nahi badalte.
- Agar "Bill value from" nahi dikh raha, to page ek baar refresh karo (phone ki app ho to browser se kholo). Phir bhi na dikhe to ruk jao aur screenshot bhejo.
- Sales → Incentive (₹) → October 2026 pehle jaisa khule. Publish se koi rakam apne aap nahi badalti.

## Publish ke baad: "Bill value from" ko MRP par karna

Ye kaam **Super admin** login se karna hai. Admin login se "Kitty on bill" wala hissa nahi badalta.

1. Browser mein page ek baar **refresh** karo.
2. **Set Targets → Set RSO Incentive** kholo, mahina **October 2026** chuno, aur **Edit** dabao.
3. "Kitty on bill" hisse mein **"Bill value from"** ko **"MRP with tax"** karo. Jab tak ye chun kar Save nahi hota, Save hua rule Final price par hi chalta hai, bilkul publish se pehle jaisa. Agar "Bill value from" nahi dikh raha to ruk jao: wo purana page hai, pehle refresh karo.
4. **"Rule"** ko **On** karo, agar bill par paisa dena hai. 10-Oct ki subah aapki screen par Rule Off tha. Rule Off rahe to kisi bill par paisa nahi banta.
5. **"Which rate a bill gets"** ki teen line dekh lo, aur jaisi chahiye waisi set karo. 10-Oct ki subah aapki screen par ye teen line us table se alag thi jo aapne 9-Oct ko batayi thi:

   | Items on the bill | 10-Oct ki subah screen par | 9-Oct ko aapne bataya tha |
   |---|---|---|
   | Diamond + Antique | Antique · ₹50 | Diamond |
   | Gold Plain + Antique | Gold Plain · ₹25 | Antique |
   | Gold Plain + Diamond + Antique | Gold Plain · ₹25 | Antique |

   Jo screen par Save hota hai, paisa usi se banta hai.
6. Neeche **Save incentive** dabao. "Incentive config saved" aana chahiye.

## Save ke baad: aap kya check kar sakte hain

**Set RSO Incentive par (October 2026):**

- "Kitty on bill" hisse mein ye line ho: "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more of the bill's MRP (with tax)."
- Upar ki patti mein "Kitty on bill: On" ho, aur uske neeche "≥ 50% of MRP".
- "Bill value from" mein "MRP with tax" likha ho.

**Sales → Incentive (₹) par (October 2026):**

- Draw wale bill (Draw discount 70,000; bill par "By: RAHUL-159" likha tha) ke RSO ki row kholo, aur usmein "Bill-wise list" kholo. Us bill ki line mein ye likha ho: "MRP ₹80,336 · Kitty ₹70,000 (87.13%)", aur rakam ₹25 ho.
- Doosra bill (SLS discount 3,150; bill par "By: MINAKSHEE-157" likha tha) kisi bhi list mein na ho. Uska discount MRP ka sirf 3.78% hai.
- Ye dono baatein tabhi milengi jab wo bill October 2026 ke hon, aur us RSO ki is mahine is page par RSO wali row ho. ₹25 isliye, kyonki us bill par ek hi item hai (22-KT ring, jise yahan Gold Plain maana gaya hai) aur ek hi RSO hai. Rakam kuch aur dikhe to screenshot bhejo.
- **Agar har RSO par "no qualifying bill" aaye:** kuch mat badlo. Pehle Set RSO Incentive par October mein ye do baatein dekh lo: Rule **On** hai, aur "Bill value from" mein wahi likha hai jo aapne chuna tha. "MRP with tax" par wahi bill ginta hai jiska SLS discount + Draw discount MRP ka aadha ya usse zyada ho, isliye pehle se kam bill aana galti nahi hai. Par draw wala bill (87.13%) aana chahiye. Agar wo bhi na aaye, to screenshot bhejo: Set RSO Incentive ka "Kitty on bill" hissa, aur us RSO ki row. Ye asli data par abhi jaancha nahi gaya hai.

**Purana khula page:** jo page publish se pehle khula tha, usmein "Bill value from" nahi hota. Mahina "MRP with tax" par Save hone ke baad aise purane page se Save karne par "Load the saved configuration before saving." aata hai aur kuch Save nahi hota. Page refresh karke dobara karo.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai; wapas jaana sirf poochh kar.

**Is publish ki ek khaas baat:** agar October ka rule "MRP with tax" par Save ho chuka ho aur uske baad purane code par wapas jaana pade, to pehle zaroor poochho. Purana code "Bill value from" ko nahi jaanta: wo us mahine ka hisaab bina bataye phir se Final price par karega.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–8 | | abhi baaki | |
| "Bill value from" = "MRP with tax", Save | | abhi baaki | |
| Save ke baad check | | abhi baaki | |
