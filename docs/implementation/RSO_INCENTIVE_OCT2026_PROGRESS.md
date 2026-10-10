# RSO incentive ka naya plan (October 2026): kaam kahan tak pahuncha

**Aakhri update:** 10-Oct-2026, 17:45 IST

**Haalat: TAYAAR.** Panchwa daur poora ho gaya: code, saari jaanch aur documents. Ab aap `docs/deploy/PUBLISH_STEPS_2026-10-10c.md` ke steps se publish kar sakte hain. AI ne koi commit, push ya publish nahi kiya hai.

**Time:** 17:45 par poora hua (6:45 kaha tha).

## Panchwa daur (10-Oct, 3:20 baje): rule aapke formula me, aur bill ki pehchan = showroom code + bill number

Aapne kaha: "muje upsell pr dena h ab yaha (Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100 wala samjhe ab ye final h" aur "bill number or showroom code ko mila k ek unique id bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi".

**Kya bana:**

1. **Rule aapke formula me.** Upsell % = (Invoice_Amt − SLS) ÷ Invoice_Amt. Ye 50% ya zyada ho to ₹25 / ₹50 / ₹100. Screen par "Min bill ÷ SLS = 2" ki jagah ek khana **"Min upsell %" = 50** hai, aur har bill ke saamne "(upsell 52.9%)" jaisa likha aata hai.
2. **Bill ki pehchan = showroom code + bill number.** CHK ka 6085 aur DLK ka 6085 do alag bill hain. Payment report aur tag-wise sales, dono isi pehchan se milte hain.

**Paisa nahi badalta:** 50% upsell aur "bill, SLS ka double" ek hi baat hai. Aapki 10 line par wahi 6 bill aate hain (6851, 6877, 6887, 6892, 6894, 6911).

**Jis bill par SLS hai hi nahi, wo isme nahi gina jata** (pehle jaisa).

**Ek baat publish hote hi lagti hai, bina Save ke:** agar October abhi "Bill ≥ 2 × SLS" par Save hai, to bill ki nayi pehchan publish ke saath hi lag jati hai. Jis bill ki kisi line par app showroom nahi pehchan paya tha, wo line ab apne showroom ke usi number wale bill se mil jati hai; isse koi bill list me aa sakta hai ya hat sakta hai. Asli data me aisi line hain ya nahi, ye dekha nahi gaya.

**Publish ke baad aapko ye karna hai (Super admin):** Set RSO Incentive → October 2026 → Edit → "Min upsell %" me 50 dekh lena → Rule **On** → "Which rate a bill gets" ki teen line dekh lena → **Save incentive**. Is Save tak October ka rule waisa hi rehta hai jaisa abhi Save hai.

**Bill 6802 (CHK) kyo nahi dikha, ye abhi pata nahi hai.** AI asli database nahi dekh paya (tool ki safety setting ne roka). Is daur ko us bill ka pakka ilaaj mat samajhiye. Publish aur Save ke baad bhi na dikhe to us bill ki do report line bhej dijiye (Payment-Wise Collection aur Tag Wise Sales Details), ya chat me di hui sirf-padhne-wali jaanch ki command chala kar uska output bhej dijiye.

### Aakhri jaanch ke nateeje (laptop par, nakli data par; 17:19 se 17:40)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,634 paas, 0 fail. 307 test chale hi nahi (unhe laptop par test database chahiye); unme se is kaam wali 4 file alag tareeke se chalayi: wahi 5 purani kami, koi nayi nahi |
| Web ke test | 965 me 965 paas |
| Build | Theek |
| Browser ke test | 7 me 7 screen paas |
| Purane mahino ka hisaab purane code se | 16 me 16 barabar (1,439 check) |
| Naye niyam | 5,482 check paas, 0 fail. Aapki 10 line isme hain, aur ek hi number wale do showroom ke bill bhi |
| Do alag review | Koi badi galti nahi mili. Ek jagah sirf comment ke shabd theek kiye gaye |

**Asli data par kuch nahi chala.** Asli data me se sirf aapki bheji report ki 10 line dekhi gayi hain.

## Chautha daur (10-Oct dopahar): "Kitty on bill" ab SLS ke upsell par

Aapne Payment-Wise Collection ki report dikha kar kaha: "EK ISSUE MILA H HAME. SLS KO LEKE HAME CHNAGE KRNA HOGA" aur "50000 ka sls h to 100000 ya usse jyada ka bill amount hona chaiye".

**Naya niyam:** bill ka amount (Invoice_Amt), us bill par SLS se bhare gaye paise ke **double ya usse zyada** ho, tab ₹25 / ₹50 / ₹100. Dono rakam Payment-Wise Collection se. Category (Gold Plain / Diamond / Antique) aur RSO tag-wise sales se, usi invoice number se. Ek bill par kai RSO hon to barabar batwara: wahi.

| Invoice | Bill amount | SLS | Milega? |
|---|---|---|---|
| 6851 | 84,930 | 40,000 | Haan |
| 6874 | 54,321 | 54,321 | Nahi |
| 6877 | 3,85,451 | 32,000 | Haan |
| 6895 | 1,20,522 | 1,20,000 | Nahi |
| 6911 | 82,489 | 40,000 | Haan |

- Ye kal wale tareeke ka ulta hai (kal: discount bill ka 50% ya zyada). Subah wala draw bill ab nahi ginega.
- Screen par "Min Kitty share %" aur "Bill value from" ki jagah ek khana: **"Min bill ÷ SLS" = 2**.
- Publish ke baad ek baar Edit → Save karna hoga, tab October naye tareeke par aayega.

**Publish ke baad aapko ye karna hai (Super admin):** Set RSO Incentive → October 2026 → Edit → "Min bill ÷ SLS" me 2 dekh lena → Rule **On** → "Which rate a bill gets" ki teen line dekh lena → **Save incentive**. Is Save tak October purane tareeke par hi chalta hai.

### Aakhri jaanch ke nateeje (laptop par, nakli data par; 14:35 se 14:45)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,624 paas, 0 fail. 303 test chale hi nahi (unhe laptop par test database chahiye); unme se is kaam wali 4 file alag tareeke se chalayi: wahi 5 purani kami, koi nayi nahi |
| Web ke test | 955 me 955 paas |
| Build | Theek |
| Browser ke test | 7 me 7 screen paas |
| Purane mahino ka hisaab purane code se | 16 me 16 barabar (1,276 check) |
| Naye niyam | 4,683 check paas, 0 fail. Aapki 10 line isme hain |

**Asli data par kuch nahi chala.** Asli data me se sirf aapki bheji report ki 10 line dekhi gayi hain.

### Do baatein jo jaise hain waise rakhi hain (sirf jaankari)

- Jo bill usi mahine me **poora wapas** ho jaye, us par paisa nahi banta. Par jis bill ka **ek hissa** wapas ho, wo apne poore bill amount par hi dekha jata hai (Payment-Wise Collection me wapsi se bill amount nahi ghat-ta).
- Jis bill par SLS hai par uski sales wali line app me nahi mili, us par kisi ko paisa nahi milta aur wo kisi list me nahi dikhta.

---

## Teesra daur (10-Oct subah): publish ho chuka hai

Ye daur 11:06 par poora hua tha aur aapne ise publish kar diya hai (commit `5c6769d`).

## Teesra daur (10-Oct): "Kitty on bill" me option: MRPWITHTAX ya FINALSALEPRICEWITHTAX

Aapne do asli bill aur report ki line dikha kar kaha: "MRPWITHTAX kar do", aur phir: "muje aap option dedo UI me he Finalsales pricewithtxa se krna h ya MRPWITHTAX se".

Isliye "Kitty on bill" me ek naya khana bana hai, **"Bill value from"**, jisme Super admin chun sakta hai:

- **MRP with tax**: discount se pehle ki rakam (report ka column MRPWITHTAX)
- **Final price with tax**: discount ke baad ki rakam (report ka column FINALSALEPRICEWITHTAX)

| Bill | Final sale price par | MRP par |
|---|---|---|
| Aapka draw wala bill (Draw discount 70,000) | milta hai, par 677% dikhta hai | milta hai, 87% dikhega |
| Aapka doosra bill (SLS discount 3,150) | nahi milta | nahi milta |
| Discount price ka ek-tihai se aadhe ke beech | mil jata hai | nahi milega |
| Poora price discount me chala jaye (customer kuch na de) | chhoot jata hai | ginega |

**Dhyan:** jo rule abhi Save hai wo publish ke baad bhi Final sale price par hi chalega, jab tak aap screen par "MRP with tax" chun kar Save nahi karte. Apne aap kuch nahi badlega.

Baaki sab wahi: SLSDISC + DRAWDISC, ₹25 / ₹50 / ₹100 ki table, RSO me barabar batwara.

Database me koi badlav nahi hai (MRPWITHTAX pehle se aata hai), isliye is baar ka publish chhota hoga.

**Publish ke baad aapko ye karna hai (Super admin):** Set RSO Incentive → October 2026 → Edit → "Kitty on bill" me "Bill value from" = **MRP with tax** → Rule **On** → "Which rate a bill gets" ki teen line dekh lena → **Save incentive**.

### Aakhri jaanch ke nateeje (laptop par, nakli data par; 10:53 se 11:04)

| Jaanch | Nateeja |
|---|---|
| Server ke test | 1,612 paas, 0 fail. 297 test chale hi nahi (unhe laptop par test database chahiye); unme se is kaam wali 4 file alag tareeke se chalayi: wahi 5 purani kami, koi nayi nahi |
| Web ke test | 941 me 941 paas |
| Build | Theek |
| Browser ke test | 7 me 7 screen paas |
| Purane mahino ka hisaab purane code se | 16 me 16 barabar (1,113 check) |
| Naye niyam (dono option) | 3,286 check paas. Ek check jaanch ki apni kami se chal nahi paya ("koi nayi table / column nahi"); wo baat code ke badlav padh kar alag se pakki ki |

**Asli data par kuch nahi chala.** Asli data me se sirf aapke bheje do bill aur report ki ek line dekhi gayi hai.

### Ek baat jo jaise hai waise rakhi hai (sirf jaankari)

Agar koi piece **usi bill par bik kar usi bill par wapas** ho jaye aur wapsi wali line me MRP na likha ho, to "MRP with tax" par us bill ka hisaab galat ho sakta hai (₹25 se ₹100 ka fark). Asli data me aisi koi line abhi tak dekhi nahi gayi. Aisa bill dikhe to bata dijiye.

---

## Pehle ke do daur (09-Oct): publish ho chuke hain

Ye dono daur 09-Oct ki shaam 18:58 par poore hue the aur aapne unhe publish kar diya hai.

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
