# Publish karne ke steps: 05-Oct-2026

Is publish mein: **Category Norms ke totals** (Gold Plain, Diamond, PJWS aur Others Weight/Carat Norm, dono tabs). Har TOTAL mein ab DIFFERENCE = ACTUAL − AUTO NORM hoga. Total mein sirf wo cells judte hain jahan Norm aur Actual dono hain. KHO, trading mein na hone wale showroom aur bina norm wale products ka apna total dikhta hai, par Difference ke bina. Saath mein: total poore number mein dikhega ("1.41L" nahi), TOTAL column ka TURN SALES cells ka jod hoga, MFG Type Norms tab par AUTO NORM ab dikhega, aur naam ke aage-peeche chhupe space wala product alag row mein aayega.

**Is baar database ka koi badlav nahi hai**, isliye backup aur migration ki zaroorat nahi. Web (screen) aur backend ki do files (Category Norms ka data aur stock drill ka naam filter) badli hain, isliye Step 7 ka restart zaroori hai. Bas ek shart hai: kal ka publish (04-Oct ka "Teesra publish", commit `caca9a9`) server par ho chuka ho. Step 0 yahi dekhta hai. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Laptop par: code GitHub par bhejna

```
git add -A
```
```
git commit -m "Category Norms: totals count only the cells that show a difference (DIFFERENCE = ACTUAL - AUTO NORM), full figures, row TURN totals, MFG norms, POS name spaces" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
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
**Theek hai agar:** pehli line mein `caca9a9` ho (kal ka What Is Sold wala commit), `git status` kuch na dikhaye, aur `sunaar-erp-api` `online` ho.
**Agar pehli line mein `caca9a9` nahi hai** (koi purana commit hai), to ruk jao: pehle [PUBLISH_STEPS_2026-10-04.md](PUBLISH_STEPS_2026-10-04.md) ka "Teesra publish" poora karo (usmein backup aur migration hain). Wo pull is naye kaam ko bhi le aayega, phir yahan Step 8 se check karna.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "Category Norms: totals count only the cells that show a difference..." aaye.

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
- Gold Plain Weight Norm kholo. Neeche TOTAL row mein kisi selling showroom ka total dekho: DIFFERENCE = ACTUAL − AUTO NORM ho (jaise Norm 20,000 aur Actual 19,000 ho to Difference −1,000).
- Sabse neeche-daayein grand total mein bhi Difference = Actual − Norm ho.
- KHO ke column ke TOTAL mein Norm aur Actual dikhe, Difference "Not available" ho.
- Grand total poore number mein ho, jaise "1,40,996.500 g" ("1.41L g" nahi).
- Jis product ke aage TURN SALES dikhta hai, uske TOTAL column ka TURN SALES us row ke cells ka jod ho.
- "MFG Type Norms" tab kholo: jahan MFG target set hai wahan AUTO NORM dikhe (pehle sab "Not available" tha).
- Diamond Carat Norm, PJWS aur Others Weight Norm par bhi yahi dekho.
- Phone par: showroom chuno, uske upar ke Norm/Actual/Diff mein bhi Diff = Actual − Norm ho.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai; wapas jaana sirf poochh kar.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–8 | | abhi baaki | |
