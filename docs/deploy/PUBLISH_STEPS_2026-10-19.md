# Publish karne ke steps: 19-Oct-2026 (What Is Sold: ek tag id ek baar, vendor ko weight nahi)

Ye kaam aapke 18-Oct ke message se hai (What Is Sold ka screenshot, 17-Oct, 59 eligible):

- **"yaha se hum jo order krte h usme vendor ko na to gross waight jaye na he net waight. or abhi tak jo jaa chuke h unmese bhi muje remove krna h vendor ko nhi dikhana."**
- **"sath he manlo ek vedor ko 10 pcs ka order gya to 10 pcs alag alag na jaye ek sath 10 lag ajye. same wese jese unke catlog se order lgta h wese pdf and all sab same chaiye."**
- **"ek or baat manlo ek vendor tag id 10 bar aa rhi h to wo ek baar he count ho yaha mtlb duplicate vendor tag id nhi chaiye hame ."**
- **"yaha bhi mt dikaho bhai ye manlo ki hame vendor tag id unique leni h yaha"**

Aapke jawab: 10 baar bika tag = **ek line, Qty 1**; screen par **1 baar (tag id)**; do showroom mein same tag = **har showroom 1 baar**.

### A. Vendor ko gross aur net weight nahi

1. What Is Sold se gaye order (list mein "Replacement" wale) ka **gross weight aur net weight vendor ko kahin nahi dikhta**: vendor ki order screen, order kholne wala drawer, Order PDF, har item ki PDF, "All items (ZIP)" aur vendor ka Excel.
2. **Jo order pehle ja chuke hain, unmein bhi.** Ye order khulte waqt hataya jata hai, isliye purana order bhi agli baar kholne ya download karne par bina weight ke aata hai. Database mein kuch nahi badla.
3. **PDF aur ZIP mein staff ke download par bhi weight nahi**, kyunki staff ye file vendor ko forward karte hain. Staff ki apni order screen par weight dikhta rahega.
4. **Diamond carat rehta hai** (aapne sirf gross aur net bola tha).
5. **Catalog order pehle jaisa:** usmein weight vendor ke apne catalog ka hai, wo dikhta rahega.
6. **Jo PDF ya Excel vendor pehle hi download kar chuka hai**, wo wapas nahi aa sakti. Wo uske paas purani hi rahegi.

### B. Ek tag id ek baar

1. **Ek showroom + ek vendor + ek vendor tag id = What Is Sold par ek row.** Baaki pieces screen par kahin nahi dikhte. Upar ke card (Eligible, Ready, Blocked, Sent, Attention) bhi ek tag id ko ek hi baar ginte hain. Isliye card ki ginti pehle se kam ho sakti hai.
2. **Us row ko bhejne par vendor ke order mein ek line, Qty 1.** Us tag ke baaki pieces bhi usi order ke saath "Sent" ho jaate hain aur queue se hat jaate hain. Skip aur Reopen bhi row ke saare pieces par lagte hain.
3. **Do showroom mein same tag id:** do row, aur har showroom ke apne order mein ek-ek line.
4. **Shabd:** "59 designs in current filters", card par "Rule-matched designs" aur "Designs sent to the portal", neeche "N designs → M portal orders". Staff ka Excel sheet ab "Sold Designs" hai.
5. **"Ek baar" screen ki tareekhon tak hai** ("yaha"). Agle din wahi tag phir bike to us din phir ek row aur phir order (Qty 1).

### C. Ek vendor ke saare designs ek saath

1. **"Select all ready (N)"**: "Select ready on this page" ke bagal mein naya checkbox. Ye saare pages ke ready designs chunta hai (1,000 tak), sirf 50 wala ek page nahi.
2. **Row ka "Send order"** ab us vendor ke **saare ready designs** ek saath drawer mein laata hai: har showroom ka ek order. Drawer mein bhejne se pehle sab dikhta hai.
3. Drawer ke "Vendor-facing preview" box mein sirf wahi hai jo vendor ko jaata hai, aur likha hai **"Gross and net weight are not sent."**
4. **Photo:** piece ki photo na ho to order aur PDF par vendor ki apni catalog photo lagti hai (usi tag id ka approved product), jaise catalog order mein. Piece ki photo ho to wahi lagti hai.

### Kya apne aap badalta hai, database, jaanch

**Publish hote hi:** What Is Sold ki ginti aur rows naye niyam se, aur vendor ko kisi bhi What Is Sold order ka weight nahi. Koi Save, koi setting nahi karni.

**Is baar database ka koi badlav nahi hai:** koi migration nahi, koi nayi table ya column nahi, aur migration ki ginti nahi badli. Isliye backup (Step 2), migration (Step 4, 5) aur purana backup hatana (Step 9) is baar nahi hain. Web (screen) aur backend dono badle hain, isliye Step 6 (build) aur Step 7 (restart) zaroori hain. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

**Jaanch kahan tak hui hai:** ye kaam laptop par nakli data par jaancha gaya hai (19-Oct, raat 12:35 tak):

- Server ke saare test: 2005 mein se 1695 pass, 0 fail. Baaki 310 database wale test hain, jo local database na hone se skip hote hain.
- Database wale What Is Sold aur catalog-photo ke SQL laptop ke andar PGlite par chale, sab sahi:
  - 18 pieces 12 rows bane;
  - ek tag ke teen piece ek line Qty 1 mein gaye;
  - do showroom ke do order bane;
  - 60,000 product wale catalog par photo dhoondhna 0.1 second se kam mein hua.
- Web ke test 976/976, build theek.
- Browser mein 15 screen (What Is Sold, vendor orders, vendor ki order screen, PDF wale button, norm orders, order exceptions) computer aur phone ki chaudai par pass.

Teen alag reviewers ne ise todne ki koshish ki. Unki 5 badi aur 11 chhoti baatein theek ki gayin. Do baatein jaan boojh kar chhodi gayin (neeche "Abhi bhi khuli baatein" mein, progress file mein). **Asli data par kuch bhi nahi jaancha gaya.** Asli data par pehli jaanch aap neeche "Publish ke baad: pehla asli send" mein karenge.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal** (VS Code mein nahi).
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Publish se pehle: do screenshot (2 minute)

1. **Sales → What Is Sold** kholo. Tareekh wahi rehne do jo khulte hi aati hai (kal ki), aur upar ke paanch card (Eligible, Ready, Blocked, Sent, Attention) ka screenshot le lo.
2. **Vendors → Orders** mein koi bhi "Replacement" wala order kholo, **"Order PDF"** download karo, aur uske "Category summary" table ka screenshot le lo. Abhi usmein "Net Wt (g)" aur "Gross Wt (g)" columns dikhte hain.

## Laptop par: code GitHub par bhejna

Ye tabhi karna jab `docs/implementation/WHAT_IS_SOLD_VENDOR_ORDER_PROGRESS.md` mein "TAYAAR" likha ho.

```
git add -A
```
```
git commit -m "What Is Sold: one row and one Qty 1 line per showroom + vendor + vendor tag id (its other pieces go with it); Select all ready across pages and a row's Send order sends that vendor's ready designs together; vendors never see gross or net weight on What Is Sold orders, sent ones too (PDF, ZIP and Excel for every viewer); a line with no piece photo shows the vendor's catalog photo of the design" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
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
- pehli line mein `b4a6a69` ho (16-Oct ka doosra publish, "RSO Kitty carry: the last cycle's negative Final Value is cut ..." wala commit);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho.

**Agar pehli line mein `b4a6a69` nahi hai:**
- **`cd23813` hai:** matlab 16-Oct ka doosra publish ([PUBLISH_STEPS_2026-10-16b.md](PUBLISH_STEPS_2026-10-16b.md)) server par nahi hua. Koi baat nahi: wo bhi sirf code tha. Isi file ke steps aage chalao: Step 3 ka pull wo kaam bhi saath le aayega. Baad mein us file ka Step 8 aur "Aaj (16-Oct) ek RSO ko check karna" wala hissa bhi dekh lena.
- **`a1af44c` hai:** matlab 16-Oct ka pehla publish bhi nahi hua. Yahan ruk jao. Pehle [PUBLISH_STEPS_2026-10-16.md](PUBLISH_STEPS_2026-10-16.md) ka "Server par" wala hissa poora karo: usmein backup (Step 2) aur migration (Step 5) hain. Us file ka Step 3 wala pull ye naya kaam bhi saath le aayega. Phir yahan Step 8 se check karna.
- **Koi aur commit hai:** ruk jao aur screenshot bhejo.

### Step 3: naya code lana
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein "What Is Sold: one row and one Qty 1 line per showroom + vendor + vendor tag id ..." aaye. Agar laptop par commit aapne kisi aur naam se kiya tha, to yahan wahi naam dikhega; ye bhi theek hai. Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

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
- **Sales → What Is Sold** (wahi kal ki tareekh):
  - card ke neeche "Rule-matched designs" aur "Designs sent to the portal" likha ho;
  - list ke upar "N designs in current filters";
  - "Select ready on this page" ke bagal mein **"Select all ready (N)"**, dono ek hi line aur ek hi oonchai par;
  - card ki ginti publish se pehle wale screenshot ke **barabar ya kam** ho (jahan ek tag kai baar bika tha, wahan kam). Zyada nahi honi chahiye.
- **Vendors → Orders** → wahi "Replacement" order → **"Order PDF"**: "Category summary" mein **"Net Wt (g)" aur "Gross Wt (g)" columns nahi** hon, aur item card par "g/pc" na ho. Diamond wale order mein "Diamond (ct)" rahega. Usi order ki staff screen par har item par Net aur Gross ab bhi dikhega (ye sahi hai, staff ke liye).
- Koi **catalog order** (jis par "Replacement" nahi likha) ki Order PDF: usmein "Net Wt (g)" aur "Gross Wt (g)" pehle jaise hon.

**Ruk jao aur screenshot bhejo agar:**
- What Is Sold ki ginti pehle se zyada aaye, ya page khule hi nahi;
- "Replacement" order ki PDF mein ab bhi Net Wt / Gross Wt aaye (page refresh karke bhi);
- catalog order ki PDF se weight gayab ho.

## Publish ke baad: pehla asli send

Pehli baar What Is Sold se order bhejte waqt ek baar dekh lena:

1. Kisi aise vendor ki row chuno jiska koi tag kal ek hi showroom mein **do ya zyada baar** bika ho. Pehle aise tag ki do row dikhti thi; ab ek dikhegi.
2. Us row par **"Send order"** dabao. Drawer mein us vendor ke saare ready designs aayenge, har showroom ka alag order. Har design ki ek line aur **Qty 1** hogi, aur vendor wale box mein koi gross/net weight nahi hoga.
3. Bhejne ke baad **Vendors → Orders** mein wo order kholo: har tag id ek hi baar, Qty 1. List mein us tag ke baaki pieces ab "Open Queue" mein nahi dikhenge.

Kuch alag dikhe to kuch mat badlo, order number ke saath screenshot bhejo.

## Purana khula page

- **What Is Sold ka jo page publish se pehle khula tha**, use bhejne se pehle **refresh zaroor karo**. Purana page ek row ke sirf ek piece ko bhejta hai, to us tag ke baaki pieces queue mein reh jaate aur refresh par phir ek row ban kar dikhte. Refresh ke baad ye nahi hota.
- **Phone ki app (Android):** alag se install ki hui app mein purani What Is Sold screen tab tak rahegi jab tak nayi app (APK) install nahi hoti. Tab tak What Is Sold browser se kholo. Vendor ka weight chhupana server par hota hai, wo phone ki purani app mein bhi lagta hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai. Purane web par turant wapas jaane ke liye `web/dist-old` rakha hai.

**Is publish ki ek khaas baat:** database mein kuch nahi badla, isliye wapas jaane mein migration nahi chahiye. Par wapas jaate hi vendor ko What Is Sold order ka gross/net weight **phir dikhne lagega**, aur What Is Sold par har piece phir alag row ho jayega. Is beech bheje gaye order waise hi rahenge (ek tag ek line). Ye code padh kar likha hai, chala kar nahi dekha gaya.

## Record

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Publish se pehle: What Is Sold card aur Replacement PDF ke screenshot | | abhi baaki | |
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 3 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 | | abhi baaki | |
| Pehla asli send dekha | | abhi baaki | |
