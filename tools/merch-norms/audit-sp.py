"""SP master audit → Excel (owner 2026-12-17). Reads the JSON of audit-sp.mjs.

    python tools/merch-norms/audit-sp.py <audit.json> <out.xlsx>
"""
import json
import sys
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

src, out = sys.argv[1], sys.argv[2]
a = json.load(open(src, encoding='utf-8'))
tags = a['tags']

REASON = {
    'no-code': ('Code nahi laga', 'Tag ke Product / Gender / MFG / Design text mein "-CODE" nahi hai (jaise "BOMBAY" hai, "BOMBAY-BO" nahi). Code lagte hi page pe khud aa jayega.'),
    'diamond-no-slabs': ('Diamond: ERP norm mein carat slab nahi', 'Product ERP ke Weight / Carat Norm (Diamond) mein hai, par uske carat slab nahi bane. Stock photos / What is sold mein dikhta hai; Transfer aur Order list mein nahi.'),
    'diamond-no-erp-norm': ('Diamond: ERP norm mein product nahi', 'Ye product ERP ke Weight / Carat Norm (Diamond) mein nahi hai (ya hidden hai). Stock photos / What is sold mein dikhta hai; Transfer aur Order list mein nahi.'),
    'diamond-carat-outside-slabs': ('Diamond: carat sabse bade slab se zyada', 'Carat ERP norm ke sabse bade slab se upar hai. Stock photos mein dikhta hai; Transfer aur Order list mein nahi.'),
    'pending-slab': ('Weight kisi slab mein nahi', 'Category ke Actual total aur "Mapping pending" mein gina jata hai, par weight slab ki table mein nahi (weight slab ki range se bahar).'),
    'group-not-on-page': ('Category group page pe nahi', 'Is Category Group (GOLD COINS) ko merch page pe liya hi nahi gaya. Lena hai to batao.'),
    'group-not-in-master': ('Category group SP mein nahi', 'Stock ki category ka naam SP ke Category Group master mein nahi mila.'),
    'other-location': ('Showroom list mein nahi', 'Tag aisi location pe hai jo ERP ki showroom list mein nahi.'),
    'not-counted': ('Gina nahi gaya', 'Builder ne is tag ko kisi count mein nahi liya.'),
}
ORDER = list(REASON)
COLL = {'gold-plain': 'Gold Plain', 'pjws': 'PJWS', 'diamond': 'Diamond', None: '—'}

wb = Workbook()
head_fill = PatternFill('solid', fgColor='16233F')
head_font = Font(bold=True, color='FFFFFF')
bold = Font(bold=True)
wrap = Alignment(wrap_text=True, vertical='top')


def sheet(ws, header, rows, widths):
    ws.append(header)
    for c in ws[1]:
        c.fill, c.font = head_fill, head_font
        c.alignment = Alignment(vertical='center', wrap_text=True)
    for r in rows:
        ws.append(r)
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = ws.dimensions


# 1. Saar
ws = wb.active
ws.title = 'Saar'
shown = [t for t in tags if t['status'].startswith('shown')]
missing = [t for t in tags if not t['status'].startswith('shown')]
ws.append(['SP master (dbo.SP_GET_PRODUCT_MAPPING_MASTERS) vs Merch page'])
ws['A1'].font = Font(bold=True, size=14)
ws.append([f"Stock date {a['stockDate']} · SP master padha {a['masterPulledAt'][:16].replace('T', ' ')} UTC · sirf padha, database mein kuch nahi badla"])
ws.append([])
ws.append(['Stock ke kul tag', len(tags)])
ws.append(['Page pe aa rahe', len(shown)])
ws.append(['Page pe nahi aa rahe', len(missing)])
for r in range(4, 7):
    ws.cell(r, 1).font = bold
ws.append([])
ws.append(['Wajah', 'Tag', 'Kahan ke', 'Matlab / kya karna hai'])
for c in ws[ws.max_row]:
    c.fill, c.font = head_fill, head_font
for key in ORDER:
    lst = [t for t in missing if t['status'] == key]
    if not lst:
        continue
    where = {}
    for t in lst:
        k = t['branch'] if key == 'no-code' else (t['product'] or t['category'])
        where[k] = where.get(k, 0) + 1
    where_txt = ', '.join(f'{k} {n}' for k, n in sorted(where.items(), key=lambda x: -x[1])[:6])
    ws.append([REASON[key][0], len(lst), where_txt, REASON[key][1]])
    for c in ws[ws.max_row]:
        c.alignment = wrap
ws.append([])
unused = [m for m in a['master'] if m['inStock'] == 0]
ws.append(['SP master ki rows', len(a['master'])])
ws.append(['Jinka stock mein ek bhi tag nahi', len(unused), '', 'Inki tag ID ho hi nahi sakti: "SP master" sheet mein "Stock tag" = 0 wali rows.'])
ws.append(['Jinke kuch tag page pe nahi', sum(1 for m in a['master'] if m['notShown']), '', '"SP master" sheet mein "Page pe nahi" > 0.'])
for c in ws[ws.max_row]:
    c.alignment = wrap
ws.column_dimensions['A'].width = 38
ws.column_dimensions['B'].width = 10
ws.column_dimensions['C'].width = 42
ws.column_dimensions['D'].width = 90

# 2. Tag IDs not on the page
ws = wb.create_sheet('Tag ID (page pe nahi)')
rank = {k: i for i, k in enumerate(ORDER)}
rows = []
for t in sorted(missing, key=lambda t: (rank.get(t['status'], 99), COLL.get(t['coll'], ''), t['product'], t['branch'], t['tag'])):
    nw = t['nw']
    try:
        nw = float(nw)
    except (TypeError, ValueError):
        pass
    ct = t['carat'] if t['coll'] == 'diamond' else ''
    try:
        ct = float(ct) if ct != '' else ''
    except (TypeError, ValueError):
        pass
    tag = int(t['tag']) if str(t['tag']).isdigit() else t['tag']
    rows.append([tag, t['branch'], COLL.get(t['coll'], t['coll']), t['category'], t['product'], t['gender'], t['mfg'], t['design'], t['size'],
                 nw, ct, REASON.get(t['status'], (t['status'],))[0]])
sheet(ws, ['Tag ID', 'Showroom', 'Page category', 'Stock category', 'Product', 'Gender', 'MFG type', 'Design', 'Size', 'NW (g)', 'Carat', 'Wajah'],
      rows, [10, 10, 13, 20, 24, 10, 20, 24, 10, 10, 8, 38])

# 3. SP master, every row
ws = wb.create_sheet('SP master')
FIELD = {'group': 'Category Group', 'product': 'Product', 'gender': 'Gender', 'mfg': 'MFG type', 'design': 'Design'}
rows = []
for m in a['master']:
    ids = [x[0] for x in m['notShown']]
    txt = ', '.join(ids)
    if len(txt) > 3000:
        txt = ', '.join(ids[:300]) + f' … (+{len(ids) - 300}, poori list "Tag ID" sheet mein)'
    mid = int(m['id']) if str(m['id']).isdigit() else m['id']
    rows.append([FIELD[m['field']], mid, m['code'], m['name'], 'Haan' if m['active'] else 'Nahi', m['inStock'], m['shown'], len(ids), txt])
sheet(ws, ['SP list', 'ID', 'Code', 'Naam', 'Active', 'Stock tag', 'Page pe', 'Page pe nahi', 'Page pe nahi: Tag ID'],
      rows, [15, 7, 8, 28, 8, 10, 10, 12, 90])

wb.save(out)
print(out, len(missing), 'tags not on the page')
