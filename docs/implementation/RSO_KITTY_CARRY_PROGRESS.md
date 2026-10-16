# RSO Kitty: negative cycle agle cycle me (16-Oct-2026): kaam kahan tak pahuncha

**Aakhri update:** 16-Oct-2026, 10:40 IST

**Haalat: TAYAAR (16-Oct, 10:40).** Teesra kaam (aakhri cycle ka cut + shuru na hui cycle khali) code, saari jaanch aur documents ke saath poora. Publish: `docs/deploy/PUBLISH_STEPS_2026-10-16b.md` (sirf code; backup aur migration nahi). AI ne koi commit, push ya publish nahi kiya hai.

**Time:** 7:46 par poora hua (9:30 kaha tha).

## Aapne kya kaha

Image (Table 1 = aaj ka tareeka, Table 2 = naya tareeka), sirf RSO ke liye.

| Sawal | Aapka jawab |
|---|---|
| Slab kis Ach% se? | **New Value ÷ Target** (jaise aaj) |
| Mahine ke aakhri cycle ka negative? | **Mahine ke saath khatam**, agla mahina 0 se |

## Naya rule (Table 2)

- Cycle ki Final Value negative ho to **koi cut nahi**, incentive 0.
- Wo negative agle cycle me **"Old Cycle Premature"** ban kar ghatta hai: Final Value = New Value + Old Cycle Premature − Current Cycle PreMature.
- Final Value 0 ya zyada ho to: slab (New Value ÷ cycle target se) × Final Value.
- Aapka Table 2: 0 + 0 + 120 = **₹120** (aaj ke "Fixed %" 10% par: −₹300).
- Ye Set RSO Incentive par mahine ka option hai: "Negative cut basis" → **"No cut, carry to next cycle"**. Purane mahine (Jul–Sep) nahi badlenge.
- SM / FM / Other staff ka hisaab nahi badalta.

## Screen par kaisa dikhega (Sales → Incentive (₹), RSO ki row kholo)

```
P1 · 1–10 Oct   target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature ₹0 · PreMature ₹12,000 · Final Value −₹2,000 → carried to P2   ₹0
P2 · 11–20 Oct  target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3   ₹0
P3 · 21–31 Oct  target ₹40,000 · New Value ₹10,000 (25%) · Old Cycle Premature −₹6,000 · PreMature ₹0 · Final Value ₹4,000 → slab 3%   ₹120
```

Bracket wala % = New Value ÷ Target. Isi se slab chunta hai, aapke jawab ke hisaab se.

## Kaam

| # | Kaam | Haalat |
|---|---|---|
| 1 | Server ka hisaab (engine) + database check (migration) | ✅ |
| 2 | Set RSO Incentive par naya option; tile par "No cut · Carry forward" | ✅ |
| 3 | Payout screen par aapke column ke naam | ✅ |
| 4 | Test: aapka Table 2 = ₹120, Table 1 (Fixed %) = −₹300 | ✅ |
| 5 | Review (3 alag jaanch): 6 baatein mili, sab theek | ✅ |
| 6 | Purana khula page ya purani Android app October ko chupchaap "Fixed %" par wapas nahi kar sakti; uska Save rok diya jata hai | ✅ |
| 7 | Documents + publish steps | ✅ |
| 8 | Aakhri jaanch (AI ne khud chalayi) | ✅ |

### Aakhri jaanch ke nateeje (laptop par, nakli data par; 07:20 se 07:45)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,958 me se 1,650 paas, 0 fail. 308 test chale hi nahi (unhe laptop par test database chahiye). Is kaam ki 3 test file alag tareeke se (PGlite par) chalayi gayi: sirf wahi 2 purani kami jo pehle se thi, koi nayi nahi |
| Web ke test | 970 me 970 paas |
| Build | Theek |
| Browser test (Set RSO Incentive + Payout) | Paas. Isme carry option Save karna, wapas padhna, phir "Fixed %" par wapas switch karna bhi hai |
| Aapka Table 2 seedha naye hisaab se | 0 / 0 / 120 = ₹120 ✅ |
| Purane mahine (Fixed % / Previous slab %) purane code jaise | 224 me 224 barabar |

**Asli data par kuch nahi chala.**

## Publish ke baad aapko ye karna hai

Set RSO Incentive → **October 2026** → Edit → "Negative cut basis" = **"No cut, carry to next cycle"** → Save incentive. Iske baad November (jab tak alag se Save na ho) bhi isi par chalega. Poore steps: `docs/deploy/PUBLISH_STEPS_2026-10-16.md`.

---

# Doosra kaam (16-Oct, 07:50): Super Admin "Undo finalize"

**Aapne kaha:** "Super Admin ko Right chaiye ki incentive finalizz hone ke baad wo unko undu kr paye galti se finaliz ho gya oct ka showroom manager ka to ab wo live nhi claculte kr paa rha h"

**Poora hua:** 8:55 AM (9:45 kaha tha). Carry ke saath ek hi publish me jayega.

**Kya banega:**

- Sales → Incentive (₹) par, finalize hue mahine me, **sirf Super Admin** ko ek button: **"Undo finalize"**. Admin ko nahi dikhega.
- Chaaron tab par: RSO, Showroom Manager, Floor Manager, Other Staff. Ek baar me ek mahina, ek tab.
- Reason likhna zaroori (jaise Unlock me).
- Dabane par us tab ka saved snapshot hat jata hai, aur sab ko (SM khud, managers) **phir se live** hisaab dikhta hai. Baad me "Finalize & Save" normal tareeke se dobara ho sakta hai.
- Hata hua snapshot (kisko kitna, total) **Change history me safe** rahta hai, kisne aur kyon hataya ke saath.
- Usi mahine ke baaki tab ka snapshot, targets, plan aur lock nahi chhede jaate.

| # | Kaam | Haalat |
|---|---|---|
| 1 | Server: undo ka rasta (sirf Super Admin) + history | ✅ |
| 2 | Screen: "Undo finalize" button + reason box | ✅ |
| 3 | Test | ✅ |
| 4 | Review (3 alag jaanch): 3 baatein mili, teeno theek | ✅ |
| 5 | Publish steps me jodna (October SM ke steps ke saath) | ✅ |
| 6 | Aakhri jaanch (AI khud) | ✅ |

**Review ke baad jude do niyam:**

- Jis mahine ka **RSO plan us mahine ke liye Save nahi hua**, uska RSO Undo mana hai. Wajah: aise mahine ko Finalize pehle se mana karta hai, to undo ke baad wo kabhi dobara finalize nahi ho pata. Pehle plan Save karo, phir Undo. Showroom Manager, Floor Manager aur Other Staff par ye niyam nahi hai.
- Agar Step 5 (migration) nahi chala, to Undo mana ho jata hai aur kuch nahi hatta. Step 5 chala kar dobara dabao.

### Aakhri jaanch ke nateeje, dono kaam ek saath (laptop par, nakli data par; 08:40 se 08:54)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,968 me se 1,658 paas, 0 fail. 310 test chale hi nahi (unhe laptop par test database chahiye); is kaam wale database test PGlite par alag se chale: sirf purani 3 kami jo pehle se thi |
| Web ke test | 974 me 974 paas |
| Build | Theek |
| Browser test: Incentive (₹) + Set RSO Incentive | Paas. Super Admin ka Showroom Manager Undo, reason, phir live; Admin ko button nahi dikhta; carry ke saare check bhi |
| Browser test: Change history | Paas ("Finalize undone") |

**Asli data par kuch nahi chala.**

**Publish ke baad October SM ke liye:** Super Admin → Sales → Incentive (₹) → October 2026 → **Showroom Manager** → **Undo finalize** → reason → laal "Undo finalize". Tab live ho jayega. Poore steps publish file me "Publish ke baad, kaam 1" me hain.


---

# Teesra kaam (16-Oct, 09:10): aakhri cycle negative ho to cut

**Aapne kaha:** "last wale me to cut krna he hame", "yaha jitna likha ho utna samje" (Deduct % of negative), aur sawal ka jawab: **"Final Value par"**.

**Poora hua:** 10:40 AM (11:15 kaha tha).

**Naya niyam ("carry" option par):**

- Cycle 1 aur 2: pehle jaisa. Negative ho to ₹0, koi cut nahi, negative agle cycle me.
- **Aakhri cycle:** Final Value negative ho to **cut = Final Value × Deduct %** (jo "Deduct % of negative" me likha ho; abhi 10%).
- Example: P3 me Old Cycle Premature −6,000, New Value 2,000, PreMature 5,000 → Final Value −9,000 → cut **−₹900**.
- Aapka Table 2 waise hi ₹120 (aakhri cycle positive hai).
- Option ka naam bhi badlega, kyunki "No cut" ab sahi nahi.
- **Naya (9:45):** "jab tak cycle start na ho tab tak prematur value us cycle me mt dikana na he uski clauclation". Jo cycle abhi shuru nahi hui (jaise aaj 16-Oct ko 21–31), usme pichhli cycle ka negative nahi dikhega, na Final Value, na cut. Screen par sirf "starts 21 Oct". 21 tarikh aate hi carry (aur aakhri cycle ka cut) lagega.

| # | Kaam | Haalat |
|---|---|---|
| 1 | Server ka hisaab (aakhri cycle ka cut + shuru na hui cycle khali) | ✅ |
| 2 | Screen ke shabd (option "Carry to next cycle, cut on last", tile "10% · Last cycle only", payout row) | ✅ |
| 3 | Test | ✅ |
| 4 | Review (2 alag jaanch): paise me koi galti nahi; screen par ek chhoti baat (−₹900 do tarah likha tha), theek | ✅ |
| 5 | Publish steps (`PUBLISH_STEPS_2026-10-16b.md`) | ✅ |
| 6 | Aakhri jaanch (AI khud) | ✅ |

### Aakhri jaanch ke nateeje (laptop par, nakli data par; 10:30 se 10:37)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,978 me se 1,668 paas, 0 fail, 310 chale nahi (test database chahiye) |
| Web ke test | 976 me 976 paas |
| Build | Theek |
| Browser test (Set RSO Incentive + Incentive (₹)) | Paas: cut wali RSO (−₹900) aur 16-Oct wali RSO (P3 "starts 21 Oct") dono |
| Aapka example seedha naye hisaab se | 31-Oct: P3 cut −₹900 ✅ · 16-Oct: P3 shuru nahi, koi carry/cut nahi ✅ · Table 2: ₹120 ✅ |

**Asli data par kuch nahi chala.**
