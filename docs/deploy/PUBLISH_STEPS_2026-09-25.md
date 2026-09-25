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
cd /opt/sunaar-erp/backend && npm ci --omit=dev && npm run migrate
```
**Theek hai agar:** koi laal `ERROR` na ho, aur aakhir me migration poori hone ka message aaye.

## Step 6: naya web app banana (build)

```
cd /opt/sunaar-erp/web && npm ci --include=dev && npm run build
```
**Theek hai agar:** aakhir me `✓ built in ...` aaye.

## Step 7: restart (5–10 second)

```
cd /opt/sunaar-erp && pm2 restart sunaar-erp-api --update-env && sleep 5 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```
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
   cd /opt/sunaar-erp && git checkout $(cat ~/erp-prev-commit.txt) && cd web && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env
   ```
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
| 1 | | abhi baaki | |
| 2 | | abhi baaki | |
| 3 | | abhi baaki | |
| 4 | | abhi baaki | |
| 5 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 | | abhi baaki | |
