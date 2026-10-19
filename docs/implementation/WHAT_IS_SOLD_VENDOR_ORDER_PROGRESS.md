# What Is Sold → vendor order (18/19-Oct-2026): kaam kahan tak pahuncha

**Aakhri update:** 19-Oct-2026, 00:40 IST

**Haalat: TAYAAR (19-Oct, 00:40 IST).** Kaam code, saari jaanch aur documents ke saath poora hai. Publish ke steps [PUBLISH_STEPS_2026-10-19.md](../deploy/PUBLISH_STEPS_2026-10-19.md) mein hain. Is baar sirf code hai: database ka koi badlav nahi, isliye backup aur migration nahi. AI ne koi commit, push ya publish nahi kiya hai.

**Time:** raat 12:40 pe poora hua (3:00 baje kaha tha). Beech mein 18:37 se 22:56 tak aapke kehne pe kaam ruka tha.

## Aapne kya kaha

| Baat | Aapka jawab |
|---|---|
| Vendor ko weight | Gross weight aur net weight **kabhi nahi** jaayega. Jo order pehle ja chuke hain, unmein bhi vendor ko nahi dikhega. |
| Ek tag id 10 baar bika | Vendor ke order mein **ek line, Qty 1**. Baaki 9 pieces bhi us order ke saath 'Sent' ho jaayenge. |
| Screen pe | Ek tag id ki **sirf ek row**. Duplicate pieces screen pe nahi dikhenge. Cards (Eligible, Ready…) bhi ek tag id ko ek hi baar ginenge. |
| Do showroom mein same tag id | **Har showroom mein 1 baar** (catalog jaisa): har showroom ka apna order. |
| 10 pcs ek saath | Ek vendor ke saare pieces ek order mein jaayein, catalog order jaisa, PDF bhi waisa hi. |

## Kya bana

1. **Vendor ko weight nahi:**
   - Vendor portal pe What Is Sold order ka gross/net weight kahin nahi aata: order screen, drawer, Order PDF, item PDF, ZIP aur Excel, kisi mein nahi. Purane bheje gaye orders bhi ab bina weight ke khulte hain.
   - PDF/ZIP mein staff ke download pe bhi weight nahi aata.
   - Staff ki order screen pe weight dikhta hai. Diamond carat rehta hai.
   - Catalog order pehle jaisa hai.
2. **Unique tag id:**
   - Ek showroom + ek vendor + ek vendor tag id = What Is Sold pe ek row, aur order mein ek line Qty 1. Us tag ke baaki pieces saath mein 'Sent' ho jaate hain.
   - Cards aur list "designs" ginte hain.
3. **Ek saath bhejna:**
   - "Select all ready (N)" saare pages ke ready designs chunta hai.
   - Row ka "Send order" us vendor ke saare ready designs ek saath laata hai, har showroom ka ek order.
4. **PDF catalog jaisa:** piece ki photo na ho to vendor ki apni catalog photo lagti hai (usi tag id ka approved product).

## Kaam

| # | Kaam | Haalat |
|---|---|---|
| 1 | Backend: What Is Sold list/count/send mein unique tag id | Poora; review ki 3 badi + 3 chhoti kamiyan theek |
| 2 | Backend + vendor screens: weight chhupana, catalog photo | Poora; review mein koi leak nahi mila; 3 chhote fix |
| 3 | What Is Sold screen: select all ready, vendor ka ek saath send | Poora; review ki 2 badi + 4 chhoti kamiyan theek, dobara jaanch mein sab pakka |
| 4 | Har hisse ki alag jaanch (review) aur fix | Poora (teen reviewer) |
| 5 | Poori test run, web build, browser check | Poora: server tests 1695 pass / 0 fail (310 database wale skip); PGlite pe SQL sab sahi; web 976/976; build theek; 15 browser screen pass; naya What Is Sold test 5/5 |
| 6 | Owner decisions doc + publish steps | Poora: `OWNER_DECISIONS_2026-09-14.md` ka 31st batch, `docs/deploy/PUBLISH_STEPS_2026-10-19.md` |

## Abhi bhi khuli baatein (aapka faisla, kuch nahi badla)

1. **Order list ka chhota photo (thumbnail):** What Is Sold order ki list mein abhi bhi khaali dibba dikhta hai. Order kholne pe aur PDF mein photo aati hai.
2. **Screen ki tareekh se bahar ka purana piece:** maan lo 6-Sep ka piece kabhi bheja nahi gaya, aur aapne 7-Sep ka bhej diya. To 6–7 Sep dekhne pe 6-Sep wala alag Ready row dikhega, aur use bhejne pe wo tag doosre order mein jaayega. Isse bachne ke liye bhejne se pehle tareekh chaudi kar lo. Ye aapke "yaha" ke hisaab se rakha hai.
3. **Photo mein tag:** agar staff ki photo mein dukaan ka tag dikhe jis par weight chhapa hai, to vendor use padh sakta hai. Code ise nahi chhupa sakta.
4. **Vendor ko staff ka naam:** order ke timeline mein vendor ko staff ka naam dikhta hai ("sent by …"). Ye is kaam mein nahi tha.
5. **Return hua piece:** reject hue order ka koi piece return ho gaya ho, to "Reopen" baaki pieces ko kholta hai. Return wala piece apni alag row mein "Attention" mein dikhta rehta hai.
