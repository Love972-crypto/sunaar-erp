# Publish karne ke steps: 25-Sep-2026

Ye file har publish ke liye ek-ek step likhti hai, aasan bhasha me. Jo step ho gaya, uska
nateeja neeche "Record" me likha jata hai, taaki agli baar yahi file dekh kar publish ho sake.

**Server:** Hostinger VPS (AlmaLinux). App `/opt/sunaar-erp` me hai, aur pm2 me naam `sunaar-erp-api` hai.
**Server kholna:** Hostinger website → VPS → **Browser terminal**.
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo.
Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Users pe asar kyun nahi padta

| Step | Users pe asar |
|---|---|
| Backup | Koi asar nahi. Sirf data padhta hai, kuch nahi badalta. |
| Code lana (pull) | Koi asar nahi. Chalta hua app purani copy se chalta rehta hai. |
| Migration | Koi asar nahi. Sirf nayi table aur column judte hain, purana app waise hi chalta hai. |
| Build | Koi asar nahi. Naya app alag se banta hai. |
| Restart | **5–10 second.** Us beech jo page khol raha ho, use ek baar refresh karna pad sakta hai. |

---

## Step 0: server ki haalat dekhna (sirf dekhna, kuch nahi badalta)

```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && grep -oE '^(DB_[A-Z_]+|DATABASE_URL)=' backend/.env
```
Aakhri hissa `.env` ki settings ke sirf **naam** dikhata hai (jaise `DB_HOST=`), password ya value nahi.

Isse teen baatein pata chalti hain:
- server pe abhi kaunsa version chal raha hai;
- server pe kisi ne koi file haath se to nahi badli, warna pull ruk sakta hai;
- pm2 me app `online` hai ya nahi.

## Step 0b: pakka karna ki ERP kaunsa pm2 app hai (sirf dekhna)

pm2 me ek se zyada app ho sakte hain. Restart sirf usi ka karna hai jo `/opt/sunaar-erp` se chalta hai.
```
for i in $(pm2 jlist | grep -oE '"pm_id":[0-9]+' | cut -d: -f2 | sort -u); do pm2 describe $i | grep -E " name | script path | exec cwd "; echo ---; done
```
**Theek hai agar:** ek app ka `exec cwd` ya `script path` `/opt/sunaar-erp/backend` wala ho. Aage restart
usi app ke naam se hoga.

## Step 1: laptop se naya code GitHub pe bhejna

Laptop pe, project folder me:
```
git push origin HEAD:main
```
**Theek hai agar:** aakhir me `ace62a3..<naya> HEAD -> main` jaisa likha aaye. Koi `rejected` na ho.

## Step 2: backup (zaroori, iske bina aage nahi badhna)

```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-09-25.dump && ls -lh ~/erp-backup-2026-09-25.dump
```
(Database ke naam me space hai: "Sunaar The Jeweller ERP". Isliye `.env` ko seedha load nahi karte,
har value alag se padhte hain. Command password screen pe nahi chhapti.)
**Theek hai agar:** aakhir me file ka size dikhe (jaise `1.2G`) aur koi `error` na ho.

## Step 3: naya code server pe lana

```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhir me naye commit ka number dikhe. `~/erp-prev-commit.txt` me purana
number save ho jata hai, jo wapas jaane me kaam aata hai.

## Step 4: migration ki ginti check karna

```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
**Theek hai agar:** `43` aaye. Kuch aur aaye to ruk jao.

## Step 5: database update (migration)

```
cd /opt/sunaar-erp/backend && npm run migrate
```
**Theek hai agar:** koi laal `ERROR` na ho, aur aakhir me migration poori hone ka message aaye.
(`npm ci` tabhi chalana hai jab `package.json`/`package-lock.json` badle hon. 25-Sep ke commit me ye nahi badle, isliye chalta hua app ke `node_modules` ko haath nahi lagaya.)

## Step 6: naya web app banana (build)

```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```
**Theek hai agar:** `✓ built in ...` aaye, aur aakhir me `dist-new/index.html` likha aaye.
Naya app `dist-new` me banta hai. Chalta hua `dist` tab tak nahi chhua jata, isliye users pe asar nahi padta.

## Step 7: restart (5–10 second)

Naya web aur naya backend ek hi pal me badalte hain. Purana web `dist-old` me rakh diya jata hai,
taaki zaroorat pade to turant wapas aa sake.
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```
Pehle ye check hota hai ki purane `dist` me koi aisi file to nahi jo naye build me nahi hai. Aisi file ho to
command wahin ruk jati hai aur kuch nahi badalta.
**Theek hai agar:** pm2 me `online` dikhe aur logs me baar-baar koi error na ho.

## Step 8: app check karna (phone aur computer dono pe)

- Home: date badal kar dekho, MoM/YoY aur Kitty ki FTD | MTD line.
- Sales Dashboard: showroom ke target, New vs Existing card.
- Floor: `/floor` aur RSO ka My customer page.
- Vendor Turn: 5 dabbe (All/Fast/OK/Slow/Dead).
- Set Targets: 6 pages.
- Stock: dead stock ka ₹.
- CRM: Scheme Calling jaldi khule.
- Advance order: photo ke saath vendor ko bhejna.
- Phone pe Customer References: kuch kata ya chadha hua na ho.

## Kuch galat ho to wapas jaana (sirf zaroorat pe)

1. Kitty ka roz ka sync band karna: `backend/.env` me `KITTY_DAY_WINDOWS=off` likho, phir restart.
2. Purana code wapas lana:
   ```
   cd /opt/sunaar-erp && git checkout $(cat ~/erp-prev-commit.txt) && cd web && rm -rf dist-bad && mv dist dist-bad && mv dist-old dist && cd .. && pm2 restart sunaar-erp-api --update-env
   ```
   (Purana web `dist-old` me pehle se bana rakha hai, isliye dobara build nahi karna padta.)
   Purane code se pehle Kitty ke din wale record hatane hain:
   `DELETE FROM kitty.period_performance WHERE window_kind = 'day';`
   Warna RSO Kitty incentive galat raste se banega.
3. Poora database wapas lana sirf tab, jab data kharab hua ho. Ye kisi jaankar ke saath karo:
   `pg_restore --clean -d "$DB_NAME" ~/erp-backup-2026-09-25.dump`

---

## Record: 25-Sep-2026

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| 0 | 25-Sep | Server `ace62a3` pe tha (main), koi file haath se nahi badli. pm2 me 3 app online: anvatrix-backend (id 3), sunaar-api (id 2), sunaar-erp-api (id 1). `.env` me DB_HOST/PORT/NAME/USER/PASSWORD/SSL maujood hain. | owner |
| 0b | 25-Sep | Pakka hua: `sunaar-erp-api` (id 1) = `/opt/sunaar-erp/backend/server.js`. Baaki do alag app hain: `sunaar-api` = `/opt/sunaar/backend` aur `anvatrix-backend` = `/var/www/anvatrix/backend`. Unhe kabhi restart nahi karna. Restart sirf `sunaar-erp-api` ka. | owner |
| 1 | 25-Sep | Laptop se `git push origin HEAD:main` kiya: `ace62a3..de8aa2b HEAD -> main`. Main ab commit `de8aa2b` pe hai. | owner |
| 2 | 25-Sep (server 12:31 UTC = 18:01 IST) | Backup bana: `/root/erp-backup-2026-09-25.dump`, 3.0G, koi error nahi. | owner |
| 3 | 25-Sep | Backup ki jaanch pass hui (pg_restore -l), phir `git pull --ff-only`. Server ab `de8aa2b` pe hai. Purana commit `~/erp-prev-commit.txt` me save hai (ace62a3). | owner |
| 4 | 25-Sep | `Migration files: 43`, isliye command aage badhi. | owner |
| 5 | 25-Sep ~18:03 IST | `npm run migrate`: har file `applied`. Nayi files: 2026_09_29_floor_no_walking, 2026_09_30_floor_not_purchased_reason, 2026_10_01_kitty_day_windows. Aakhri file 2026_08_19_branch_roster, koi ERROR nahi. `npm ci` nahi chalaya, kyunki packages nahi badle. | owner |
| 6 | 25-Sep | `npx vite build --outDir dist-new`: `✓ built in 10.65s`, `dist-new/index.html` bana. Chalta hua `dist` nahi chhua gaya. | owner |
| 7 | 25-Sep 18:05 IST | `Sirf purane dist me: kuch nahi`, phir web ka swap (purana web `dist-old` me) aur `pm2 restart sunaar-erp-api`: online, restart count 175 se 176. Logs saaf: API port 5000 pe chal raha hai, saare cron scheduled, payments/crm schema ready, kitty-sync shuru. Koi error nahi. | owner |
| 8 | | abhi baaki | |
