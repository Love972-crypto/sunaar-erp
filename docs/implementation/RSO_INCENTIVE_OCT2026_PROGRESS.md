# RSO incentive ka naya plan (October 2026): kaam kahan tak pahuncha

**Aakhri update:** 09-Oct-2026, 18:58 IST

**Haalat: TAYAAR.** Code, saari jaanch aur documents poore ho gaye. Ab aap jab chahein `docs/deploy/PUBLISH_STEPS_2026-10-09.md` ke steps se publish kar sakte hain. AI ne koi commit, push ya publish nahi kiya hai.

**Time:** 18:58 par poora hua. (Pehle 6:00 kaha tha. 4:57 se 5:50 tak AI ki limit lag gayi thi aur kaam ruka raha, isliye ek ghanta aage gaya.)

## Kya bana (dono daur)

| # | Kaam | Haalat |
|---|---|---|
| 1 | Diamond / Antique ka slab showroom ke share se ("Slab picked by") | Ho gaya |
| 2 | "Kitty on bill": SLS + Draw discount bill ke 50% ya zyada ho to ₹25 / ₹50 / ₹100 (sirf Super admin badal sakta hai) | Ho gaya |
| 3 | Ek bill par kai RSO hon to rakam un RSO me barabar bante (5 RSO, ₹25 → har ek ko ₹5). Floor Manager jaise log ginti me nahi | Ho gaya |
| 4 | Plan Save na ho to pichhle mahine ka plan chalta rahe, aur Finalize tab tak ruke jab tak plan Save na ho | Ho gaya |
| 5 | Plan ke number sirf Super admin aur Admin padh sakein | Ho gaya |
| 6 | "Incentive by head" ki pattiyon me rang | Ho gaya |
| 7 | "Show history" me wahi line dikhe jo badli hai | Ho gaya |

## Aapke jawab jinke liye code nahi, screen par number daalna hai (publish ke baad)

| Aapka jawab | Screen par kya karna hai |
|---|---|
| Tag wala extra sabse neeche wale slab par bhi | "From slab number" = 1 |
| Tag 70000 khud bhi gina jayega | "Tag number up to" = 70000 |
| Collection ki ₹1,000 / ₹1,500 wali rakam October se band | "Kitty Collection (flat ₹)" card ke slab hatane hain |
| "Salary*2 (for 10 days)" pehle se set hai | Kuch nahi |
| Manager apne RSO ke doosre showroom wale bill dekh sakta hai | Kuch nahi |

Poore steps: `docs/deploy/PUBLISH_STEPS_2026-10-09.md`.

## Aakhri jaanch ke nateeje (laptop par, nakli data par; 17:53 se 18:11)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,602 paas, 0 fail. 292 test chale hi nahi (unhe laptop par test database chahiye, jo nahi hai); unme se 4 file alag tareeke se chalayi: koi nayi kami nahi |
| Web ke test | 929 me 929 paas |
| Build | Theek |
| Browser ke test | 7 me 7 screen paas |
| Purane mahino ka hisaab purane code se | 16 me 16 barabar (950 check) |
| Naye niyam | 732 me 732 check paas |

**Asli data par abhi kuch nahi chala.** Asli data par pehli jaanch aap publish ke baad "Bill-wise list" me karenge (steps me likha hai).

## Aapka sawal (14:30): "RSO ka Diamond / Antique target showroom ki sales par depend karta hai to set kaise hoga"

- RSO ke liye alag se kuch set **nahi** karna. Set RSO Incentive par Diamond aur Antique ke card me **"Slab picked by" → "Showroom share %"** chunna hai aur slab ke number bharne hain. Mahine me ek baar, phir Save.
- Share system khud sales se nikalta hai: **showroom ki Diamond sale ÷ showroom ki total sale**. Koi number type nahi karna.
- Example: showroom ki total sale ₹1,00,00,000, Diamond ₹10,40,000 → share 10.40% → 0.80% wala slab. RSO ne apna Diamond ₹4,00,000 becha → ₹3,200.
- Us showroom ke har RSO ka slab same; paisa har ek ko apni Diamond sale par.
- "Total sale 80% se kam ho to ek slab neeche" ke liye sirf showroom ka Total Sale target chahiye (Set Showroom Targets, pehle jaisa).
- RSO targets ki Excel ke "Diamond x" aur "Antique/PJWS x" column is option me slab nahi chunte. Unhe jaise hain waise rehne dein.
- Agar aapka matlab kuch aur hai to ek example likh dijiye.

## Dhyan rakhne wali baatein

- Naye slab ke number (9 / 10 / 11 / 12 aur 27 / 28.5 / 30 / 33) **publish se pehle purani screen par mat daalna**. Purana code inhe RSO ke apne target ka % maan lega aur zyada paisa ban jayega. Publish ke baad bhi sirf us screen par daalna jahan "Slab picked by" dikhta hai.
- Is kaam me database me 2 naye column judte hain. Publish ke steps me backup pehle aata hai.
- Publish ke baad jis mahine ka plan kabhi Save nahi hua (aur Finalize nahi hua), uska chalta hisaab badal sakta hai: pehle wo purane (June 2026 wale) slab par banta tha, ab pichhle mahine ke plan par banega. Jo mahina Finalize ho chuka hai uska saved total nahi badalta.

## Aapse poochhna kuch baaki nahi hai

Jo screen par pehle se set hai (jaise Kitty ka "one slab up", "Salary*2") wo waisa hi chalta hai. Teen chhoti baatein jaisi hain waisi rakhi hain; ye sirf jaankari ke liye hain, inke liye kuch karna nahi hai:

1. Jab tak mahine ka plan Save nahi hota, pichhle mahine ke special tag chalte hisaab me nahi lagte. Save karte hi lag jate hain.
2. Download wali file (CSV) me har rakam poore rupaye me hoti hai, isliye "Kitty on bill" ka ₹12.50 wahan 13 dikhta hai. Screen par ₹12.50 hi dikhta hai.
3. Teen RSO aur ₹25 ka bill: har ek ko ₹8.33.

Inme se kuch badalwana ho to bata dijiye.
