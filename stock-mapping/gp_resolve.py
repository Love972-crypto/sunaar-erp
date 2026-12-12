import sys, re, json, csv, collections, os
S, OUT = sys.argv[1], sys.argv[2]
code = lambda v: (m.group(1) if (m := re.search(r'-\s*([A-Z0-9]+)\s*$', (v or '').strip().upper())) else '')
tree = json.load(open(f'{S}/gp_tree.json', encoding='utf-8'))
tree = [t for t in tree if t['design']]
PRODUCTS = {code(t['product']): t['product'] for t in tree}
# Old product codes -> the Excel product of the same family (user rule for bangle: VL/VG/VB -> BE; codes after "-" place the piece)
FAMILY = {**{k: k for k in PRODUCTS}, 'VL': 'BE', 'VG': 'BE', 'VB': 'BE',
          'FL': 'RG', 'FG': 'RG', 'ED': 'ER', 'ES': 'ER', 'EH': 'ER', '2E': 'ER',
          'BG': 'BT', 'BL': 'BT', 'BO': 'BT', 'CG': 'CH', 'CL': 'CH', 'CX': 'CH', 'CU': 'CH'}
DESIGN_ALIAS = {'FA': 'FP'}   # user 2026-12-09: FA and FP both mean FANCY PLAIN
slot = {(code(t['product']), code(t['gender']), code(t['mfg']), code(t['design'])): t for t in tree}
by_design = collections.defaultdict(list)
for t in tree: by_design[(code(t['product']), code(t['gender']), code(t['design']))].append(t)
genders = collections.defaultdict(set)
for t in tree: genders[code(t['product'])].add(code(t['gender']))

tags = list(csv.DictReader(open(f'{S}/gp/gold-plain-tags.csv', encoding='utf-8')))
for r in tags:
    kp, kg, km, kd = code(r['product']), code(r['gender']), code(r['mfg']), code(r['design'])
    alias = DESIGN_ALIAS.get(kd); kd = alias or kd
    fam = FAMILY.get(kp)
    r.update(status='RETAG', rule='', note='', excel_product='', excel_gender='', excel_mfg='', excel_design='')
    hit = None
    if not kp: r['rule'] = 'product has no code (old name)'
    elif not fam: r['status'], r['rule'] = 'NOPRODUCT', f'product code {kp} not in Excel GOLD PLAIN'
    elif kg not in genders[fam]: r['rule'] = f'gender code {kg or "(none)"} not under {PRODUCTS[fam]}'
    elif (fam, kg, km, kd) in slot: hit = slot[(fam, kg, km, kd)]; r['status'], r['rule'] = 'OK', 'exact codes'
    elif len(by_design.get((fam, kg, kd), [])) == 1:
        hit = by_design[(fam, kg, kd)][0]; r['status'], r['rule'] = 'OK', f'MFG from design code ({km or "none"} -> {code(hit["mfg"])})'
    else:
        n = len(by_design.get((fam, kg, kd), []))
        r['rule'] = f'design code {kd or "(none)"} not under {PRODUCTS[fam]} / {r["gender"].strip()}' if n == 0 else f'design {kd} sits under {n} MFGs; MFG code {km} not one of them'
    notes = []
    if alias: notes.append('design FA = FP (Fancy Plain)')
    if fam and fam != kp: notes.append(f'product {kp} -> {fam}')
    r['note'] = '; '.join(notes)
    if fam: r['excel_product'] = PRODUCTS[fam]
    if hit: r['excel_gender'], r['excel_mfg'], r['excel_design'] = hit['gender'], hit['mfg'], hit['design']

os.makedirs(OUT, exist_ok=True)
fields = ['status', 'rule', 'note', 'tag', 'branch', 'product', 'gender', 'mfg', 'design', 'size', 'nw', 'excel_product', 'excel_gender', 'excel_mfg', 'excel_design']
with open(f'{OUT}/gold-plain-tags.csv', 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.DictWriter(f, fieldnames=fields, extrasaction='ignore'); w.writeheader(); w.writerows(tags)
json.dump([{**t, 'key': '/'.join(code(t[k]) for k in ('product', 'gender', 'mfg', 'design'))} for t in tree],
          open(f'{OUT}/gold-plain-codes.json', 'w', encoding='utf-8'), indent=1)

print('status', collections.Counter(r['status'] for r in tags), len(tags))
print('\n== by Excel product: OK / RETAG / total')
agg = collections.defaultdict(collections.Counter)
for r in tags: agg[r['excel_product'] or '(none)'][r['status']] += 1
for p, c in sorted(agg.items(), key=lambda x: -sum(x[1].values())): print(f'  {p:<18} OK {c["OK"]:>5}  RETAG {c["RETAG"]:>5}  NOPRODUCT {c["NOPRODUCT"]:>4}')
print('\n== RETAG reasons (top 45)')
for k, n in collections.Counter((r['excel_product'], r['rule']) for r in tags if r['status'] == 'RETAG').most_common(45): print(f'  {n:>5}  {k[0]:<16} {k[1]}')
print('\n== OK via MFG-from-design (top 15)')
for k, n in collections.Counter((r['excel_product'], r['rule']) for r in tags if r['status'] == 'OK' and r['rule'] != 'exact codes').most_common(15): print(f'  {n:>5}  {k[0]:<16} {k[1]}')
bangle = [r for r in tags if r['excel_product'] == 'BANGLE-BE' or 'BANGLE' in r['product'].upper()]
print('\nbangle check:', len(bangle), collections.Counter(r['status'] for r in bangle))
