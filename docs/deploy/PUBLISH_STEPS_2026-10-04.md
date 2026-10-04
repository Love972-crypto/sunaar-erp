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
