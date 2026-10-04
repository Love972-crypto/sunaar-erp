# Publish karne ke steps: 04-Oct-2026

Is publish mein do kaam server par jayenge:

1. **Scheme Calling: Draw date se calling** (04-Oct-2026 ka kaam). Calling list mein "Draw date" ka date picker.
2. Jo kaam 25-Sep ke publish ke baad `main` par aaya aur server par abhi tak na chadha ho: Other Staff ko Users role banana (01-Oct) aur Scheme Calling ko aasan banana (02-Oct).

Tareeka wahi hai jo [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) mein hai. Users par asar sirf restart ke 5–10 second ka hota hai.

**Server:** Hostinger VPS. App `/opt/sunaar-erp` mein hai, pm2 mein naam `sunaar-erp-api`.
**Server kholna:** Hostinger website → VPS → **Browser terminal**.
**Niyam:** har command poori copy-paste karo. Ek step ka nateeja dekh kar hi agla step karo. Kuch bhi ajeeb dikhe to ruk jao aur screenshot bhejo.

## Is baar migration kyun chalani hai

01-Oct ke kaam (Other Staff) ne database ki do files badli thi: `backend/db/schema.sql` aur `backend/db/migrations/2026_09_27_floor_greeter.sql`. Isliye Step 5 (migration) zaroori hai, aur usse pehle Step 2 (backup) bhi. Aaj ke Draw date wale kaam mein database ka koi badlav nahi hai. Koi naya package nahi hai, isliye `npm ci` nahi chalana.

---

## Laptop par: code GitHub par bhejna

Project folder ke terminal mein, ek-ek karke:

```
git add -A
```
```
git commit -m "Scheme Calling: Draw date filter on the Calling list (calendar marks the draw dates), with tests and documents" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
**Theek hai agar:** push ke aakhir mein `74a5679..<naya> HEAD -> main` jaisa likha aaye aur koi `rejected` na ho.

---

## Server par

### Step 0: server ki haalat dekhna (sirf dekhna, kuch nahi badalta)

```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && ls -lh ~/erp-backup-*.dump; df -h ~ | tail -1
```
**Theek hai agar:**
- pehli line mein `de8aa2b` ya uske baad ka commit ho (jaise `216029d`, `a751e19`, `74a5679`);
- `git status` kuch na dikhaye (server par kisi ne koi file haath se nahi badli);
- pm2 mein `sunaar-erp-api` `online` ho;
- aakhri line ke `Avail` mein kam se kam `5G` khali ho (naya backup lagbhag 3G ka banta hai).

### Step 2: backup (zaroori, iske bina aage nahi badhna)

```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-10-04.dump && ls -lh ~/erp-backup-2026-10-04.dump
```
**Theek hai agar:** aakhir mein file ka size dikhe (jaise `3.0G`) aur koi `error` na ho. Command password screen par nahi chhapti.

### Step 3: naya code server par lana

```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
**Theek hai agar:** aakhri line mein naya commit dikhe, jiske aage `Scheme Calling: Draw date filter on the Calling list` likha ho. Purana commit `~/erp-prev-commit.txt` mein save ho jata hai.

### Step 4: migration ki ginti check karna

```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
**Theek hai agar:** `43` aaye. Kuch aur aaye to ruk jao.

### Step 5: database update (migration)

```
cd /opt/sunaar-erp/backend && npm run migrate
```
**Theek hai agar:** koi laal `ERROR` na ho, aur aakhir mein migration poori hone ka message aaye.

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

### Step 8: app check karna (phone aur computer dono par)

- CRM → Scheme Calling → Calling list: filter row mein "All draw dates" ka picker dikhe.
- Picker kholo: jin dates par draw wale account hain un par nishaan ho. Ek nishaan wali date chuno: list, upar ke 4 number aur chip "Draw date: ..." usi date ke ho jayen.
- Chip ka ✕ dabao ya calendar mein "All draw dates": poori list wapas aaye.
- Ek account kholo, call save karo: pehle jaisa chale.
- Phone par: Filters ke andar "Draw date" dikhe aur calendar poora khule.
- Organization → Users page pehle jaisa khule (01-Oct ka Other Staff wala kaam isi page par hai).
- Home aur Sales Dashboard pehle jaise khulen.

### Step 9: purana backup hatana (Step 8 theek hone ke baad)

Disk par sirf naya backup rakhna hai. Purana (`erp-backup-2026-09-25.dump`, lagbhag 3G) tab tak rakho jab tak naya backup ban kar jaanch mein theek na nikle aur Step 8 mein app theek na chale: agar naye backup mein koi kharabi ho, to tab tak wahi sahara hai.

```
cd ~ && /usr/pgsql-17/bin/pg_restore -l erp-backup-2026-10-04.dump > /dev/null && echo "Naya backup theek hai" && rm -v erp-backup-2026-09-25.dump; ls -lh erp-backup-*.dump; df -h ~ | tail -1
```
**Theek hai agar:** pehle `Naya backup theek hai`, phir `removed 'erp-backup-2026-09-25.dump'` aaye, list mein sirf `erp-backup-2026-10-04.dump` bache, aur `Avail` lagbhag 3G badh jaye. Agar `Naya backup theek hai` nahi aaya, to command ne kuch delete nahi kiya: ruk jao aur screenshot bhejo.

**Agar Step 0 mein jagah kam ho** (`Avail` 4G se kam), to purana backup Step 2 se pehle hata do, phir Step 2 chalao. Step 2 fail ho to aage mat badhna:
```
rm -v ~/erp-backup-2026-09-25.dump && df -h ~ | tail -1
```

`web/dist-old` mat hatana: wo chhota hai, aur app ko turant purane web par wapas laane ke kaam aata hai.

## Kuch galat ho to

Khud kuch mat chalao. Screenshot bhejo. Wapas jaane ka tareeka [PUBLISH_STEPS_2026-09-25.md](PUBLISH_STEPS_2026-09-25.md) ke "Kuch galat ho to wapas jaana" hisse mein hai; wo sirf zaroorat par aur poochh kar chalana hai.

---

## Record: 04-Oct-2026

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0 | | abhi baaki | |
| 2 | | abhi baaki | |
| 3 | | abhi baaki | |
| 4 | | abhi baaki | |
| 5 | | abhi baaki | |
| 6 | | abhi baaki | |
| 7 | | abhi baaki | |
| 8 | | abhi baaki | |
| 9 | 04-Oct (backup 08:52 server time) | `pg_restore -l` se naye backup ki jaanch pass: `Naya backup theek hai`. `erp-backup-2026-09-25.dump` hata diya (root ka `rm` har file par `y` poochhta hai). Disk par 3.1G ke 4 backup aur mile: `erp-backup-2026-10-01.dump`, `erp-backup-2026-10-02.dump`, `erp-backup-2026-10-02b.dump`, `erp-backup-2026-10-04.dump`. Disk 99G, 36G bhara, 63G khali. Phir pehle teeno bhi hataye (naye backup ki jaanch dobara pass, har file par `y`). Ab sirf `erp-backup-2026-10-04.dump` bacha hai. Disk 99G, 27G bhara, 73G khali. | owner |

---

# Doosra publish, 04-Oct-2026 (shaam): What Is Sold

Is publish mein: order ki rok hatna (design code naam se map), vendor naam se apne aap map, har piece par "Change vendor", VENDOR TAG ID, aur har piece par 5 tak photo jo vendor ko dikhti hain.

**Is baar migration hai:** photo ke liye ek nayi table (`sales.what_is_sold_photos`), jiski aapne haan di thi. Isliye backup zaroori hai. Migration sirf nayi table banati hai; purana data nahi chhuti. Koi naya package nahi, isliye `npm ci` nahi chalana.

## Laptop par
```
git add -A
```
```
git commit -m "What Is Sold: norm and vendor mapping by name, Change vendor, Vendor Tag ID, up to 5 photos per piece shown to the vendor" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```

## Server par

**Step 0 (sirf dekhna):**
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && ls -lh ~/erp-backup-*.dump; df -h ~ | tail -1
```
Theek hai agar `git status` khaali ho, `sunaar-erp-api` online ho, aur Avail 5G se zyada ho.

**Step 2 (backup):**
```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-10-04b.dump && ls -lh ~/erp-backup-2026-10-04b.dump
```
Theek hai agar aakhir mein file ka size dikhe (lagbhag 3.1G) aur koi error na ho.

**Step 3 (code lana):**
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
Theek hai agar aakhri line mein "What Is Sold: norm and vendor mapping by name..." aaye.

**Step 4 (migration ki ginti):**
```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
**Is baar `44` aana chahiye** (photo ki nayi file judi hai). Kuch aur aaye to ruk jao.

**Step 5 (migration):**
```
cd /opt/sunaar-erp/backend && npm run migrate
```
Theek hai agar koi laal `ERROR` na ho, aur `2026_10_04_what_is_sold_photos` applied dikhe.

**Step 6 (build):**
```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```

**Step 7 (restart, 5–10 second):**
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```

**Step 8 (app check):**
- What Is Sold → NOSE PIN wala piece kholo: details mein VENDOR TAG ID dikhe, aur portal recipient ke saath "matched by name" (agar mapping save nahi thi).
- Usi piece mein "Add photos" se ek photo lagao: photo dikhe, "1 of 5 photos" likha aaye.
- "Send order" → "Check capacity again": "norm-product mapping" wali rok nahi aani chahiye. Koi aur rok (jaise norm bhara hai) aaye to screenshot bhejo.
- Order bhej do to vendor login se wo order kholo: photo dikhni chahiye.

**Step 9 (purana backup hatana, Step 8 theek hone ke baad):**
```
cd ~ && /usr/pgsql-17/bin/pg_restore -l erp-backup-2026-10-04b.dump > /dev/null && echo "Naya backup theek hai" && rm -v erp-backup-2026-10-04.dump; ls -lh erp-backup-*.dump; df -h ~ | tail -1
```
`rm` poochhega, `y` dabana. Theek hai agar aakhir mein sirf `erp-backup-2026-10-04b.dump` bache.

## Record: doosra publish

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–9 | | abhi baaki | |

---

# Teesra publish, 04-Oct-2026 (raat): What Is Sold par norm ki rok hatana

Is publish mein: What Is Sold se order par norm ki koi rok nahi; send screen par peeli warnings nahi, sirf ek line; har piece mein left mein kya order ho raha hai aur right mein norm ki jaankari; Diamond mein pehle Carat, PJWS mein pehle Net weight; vendor ke naam mein chhote/bade akshar, space aur point ka farak nahi; "Account #" kahin nahi; har page par checkbox ka tick dabbe ke beech mein.

**Is kaam mein database ka koi badlav nahi hai** (koi nayi migration nahi, ginti 44 hi rahegi). Phir bhi backup aur migration ke step rakhe hain: agar doosra publish (photo wali table) server par abhi tak nahi chala, to wo isi mein chal jayega. Jo migration pehle lag chuki hai, wo dobara chalane se kuch nahi badalti. Koi naya package nahi, isliye `npm ci` nahi chalana.

## Laptop par
```
git add -A
```
```
git commit -m "What Is Sold: no norm limit on its orders, vendor name match ignores case and punctuation, two-column send lines, no account numbers, centred checkbox tick" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
```
git push origin HEAD:main HEAD:backup/2026-09-21-erp-rebuild
```
Theek hai agar push ke aakhir mein `-> main` likha aaye aur koi `rejected` na ho.

## Server par (Hostinger → VPS → Browser terminal)

**Step 0 (sirf dekhna):**
```
cd /opt/sunaar-erp && git log --oneline -1 && git status --short | head -20 && pm2 list && ls -lh ~/erp-backup-*.dump; df -h ~ | tail -1
```
Theek hai agar `git status` khaali ho, `sunaar-erp-api` online ho, aur Avail 5G se zyada ho.

**Step 2 (backup):**
```
cd /opt/sunaar-erp/backend && g(){ grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; } && PGSSLMODE="$( [ "$(g DB_SSL)" = "true" ] && echo require || echo prefer )" PGPASSWORD="$(g DB_PASSWORD)" /usr/pgsql-17/bin/pg_dump -h "$(g DB_HOST)" -p "$(g DB_PORT)" -U "$(g DB_USER)" -d "$(g DB_NAME)" -Fc -f ~/erp-backup-2026-10-04c.dump && ls -lh ~/erp-backup-2026-10-04c.dump
```
Theek hai agar aakhir mein file ka size dikhe (lagbhag 3.1G) aur koi error na ho.

**Step 3 (code lana):**
```
cd /opt/sunaar-erp && git rev-parse --short HEAD > ~/erp-prev-commit.txt && git pull --ff-only && git log --oneline -1
```
Theek hai agar aakhri line mein "What Is Sold: no norm limit on its orders..." aaye.

**Step 4 (migration ki ginti):**
```
cd /opt/sunaar-erp && grep -oE "'[^']+\.sql'" backend/db/migrate.js | wc -l
```
`44` aana chahiye. Kuch aur aaye to ruk jao.

**Step 5 (migration):**
```
cd /opt/sunaar-erp/backend && npm run migrate
```
Theek hai agar koi laal `ERROR` na ho.

**Step 6 (build):**
```
cd /opt/sunaar-erp/web && npx vite build --outDir dist-new --emptyOutDir && ls dist-new/index.html
```

**Step 7 (restart, 5–10 second):**
```
cd /opt/sunaar-erp/web && EXTRA=$(comm -23 <(ls dist | sort) <(ls dist-new | sort)) && echo "Sirf purane dist me: ${EXTRA:-kuch nahi}" && [ -z "$EXTRA" ] && rm -rf dist-old && mv dist dist-old && mv dist-new dist && cd .. && pm2 restart sunaar-erp-api --update-env && sleep 8 && pm2 list && pm2 logs sunaar-erp-api --lines 40 --nostream
```

**Step 8 (app check):**
- What Is Sold mein wo pieces chuno jo pehle "Blocked" aate the (jaise EARRING HOOP ER3497C aur NOSE PIN NP1038), phir "Send order".
- Drawer mein peeli warnings na hon. Upar sirf ek line: "The norm limit does not apply to What Is Sold orders...".
- Har piece mein left side par naam, code, Qty, aur Diamond piece mein sabse pehle "Diamond ... ct" ho. Right side par "NORM" ke neeche Norm, Stock, Incoming, Allowance hon, ya ek line ki wo kyun nahi hain.
- "Create & Send" button chalu ho, norm bhara ho tab bhi.
- Vendor group ke upar sirf vendor ka naam ho, "Account #" nahi. "Change vendor" ki list mein bhi sirf naam hon.
- Kisi bhi page par checkbox tick karo: tick dabbe ke beech mein ho.
- Ek order bhej ke dekho: vendor login mein wo order dikhe.

**Step 9 (purane backup hatana, Step 8 theek hone ke baad):**
```
cd ~ && /usr/pgsql-17/bin/pg_restore -l erp-backup-2026-10-04c.dump > /dev/null && echo "Naya backup theek hai" && for f in erp-backup-*.dump; do [ "$f" = erp-backup-2026-10-04c.dump ] || rm -v "$f"; done; ls -lh erp-backup-*.dump; df -h ~ | tail -1
```
`rm` har purani file par poochhega, `y` dabana. Theek hai agar pehle `Naya backup theek hai` aaye aur aakhir mein sirf `erp-backup-2026-10-04c.dump` bache. `Naya backup theek hai` na aaye to kuch delete nahi hota: ruk jao aur screenshot bhejo.

## Record: teesra publish

| Step | Kab | Kya hua | Kisne kiya |
|---|---|---|---|
| Laptop: commit aur push | | abhi baaki | |
| 0–9 | | abhi baaki | |
