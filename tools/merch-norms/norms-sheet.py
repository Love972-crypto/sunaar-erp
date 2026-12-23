"""Owner's norms sheet ("CATEGORY UPDATE" Google Sheet, downloaded as .xlsx) -> config/norms.json,
and the weight slabs of divisions.json where the sheet's slabs differ from the page's.

The sheet has one tab per collection x showroom ("GOLD PLAIN NORMS - CHK", "PJWS NORMS - MMK", ...).
Row 1 holds the weight slab labels ("0 - 5", "30-35"), row 2 the column names (PCS / AVG WEIGHT / WT),
then PRODUCT / GENDER / MFG TYPE / DESIGN (blank = same as above) and the PCS per slab.

The sheet has names only, no codes. The owner chose (2026-12-15) to take each row's codes from the
coded Excel tree (config/excel/*-codes.json: "NAME-CODE" per level). A row whose four names are not
in that tree is listed under "unmatched" and left out: never guessed. The build then joins the
norms to the stock by code -> master ID only.

Slabs (owner, 2026-12-15: the page takes the sheet's slabs where they differ): for each division
(product code x gender code), the slabs that hold a non-zero norm in any showroom. If each of them is
already one of the division's slabs, the division keeps its slabs. If not, its slabs become the
sheet's ones from the first to the last non-zero slab, with a slab to fill a gap, one below for the
page's old lower edge and one above up to the page's old top (so no stock falls outside).

Rows the tree does not have (owner, 2026-12-15): the owner's code list ("N18 Gold Plain - Codes to
Fill" Excel: its MFG TYPE and DESIGN sheets are the master lists NAME / ID / CODE, plus any code filled
in on its first sheet). Saved once with --codes into config/excel/name-codes.json. A level the tree
does not have is looked up there by its exact name (the list's name or the SP master's name, both give
the same code); a name with two codes, or none, is not used.

Sheet spellings the owner said are the same name (2026-12-15): name-codes.json "sameAs", per level,
e.g. gender LEDIES = LADIES, product ERRING = EARRING; sameAs["pjws"] etc. holds rules for one collection
only. Applied to the sheet's names before any lookup.

Rows that did not match are also written to an Excel for the owner (stock-mapping/, not committed):
which level did not match (product / gender / MFG / design) and the names the coded Excel has there.

Run (writes norms.json and the two Excels; with --apply also divisions.json):
  python tools/merch-norms/norms-sheet.py "<CATEGORY UPDATE.xlsx>" [--apply] [--codes "<Codes to Fill.xlsx>"]
      [--fill "<Norms - naam nahi mile ....xlsx with codes filled in>"]
"""
import json
import re
import sys
from datetime import date
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / 'backend' / 'src' / 'services' / 'merchNorms' / 'config'
COLLECTIONS = {'GOLD PLAIN': ('gold-plain', 'gold-plain-codes.json'), 'PJWS': ('pjws', 'pjws-codes.json')}
SHEET_ID = '186bJVppaqGwcAtJ8iHVG9pchlIGENdHf7QJHtZcpFwU'


def up(s):
    return re.sub(r'\s+', ' ', str(s or '').strip().upper())


def name_of(name_code):
    """'PLAIN-SIKHI-PB' -> 'PLAIN-SIKHI' (the code is after the last '-')."""
    return up(re.sub(r'-[^-]*$', '', str(name_code)))


def code_of(name_code):
    return up(str(name_code).rsplit('-', 1)[-1])


def slab_of(label):
    nums = re.findall(r'\d+(?:\.\d+)?', str(label or ''))
    if len(nums) < 2:
        return None
    a, b = float(nums[0]), float(nums[1])
    return (int(a) if a.is_integer() else a, int(b) if b.is_integer() else b)


def read_tab(ws):
    rows = list(ws.iter_rows(values_only=True))
    head1, head2 = list(rows[0]), list(rows[1])
    cols = []
    for j, v in enumerate(head2):
        if up(v) != 'PCS':
            continue
        label = next((head1[k] for k in range(j, max(-1, j - 3), -1) if head1[k] not in (None, '')), None)
        rng = slab_of(label)
        if rng is None:
            raise SystemExit(f'{ws.title}: PCS column {j + 1} has no weight slab label above it')
        cols.append((j, rng))
    out, product, gender, mfg = [], None, None, None
    for i, r in enumerate(rows[2:], start=3):
        r = list(r) + [None] * 4
        if r[0]:
            product = up(r[0])
        if r[1]:
            gender = up(r[1])
        if up(r[2]) in ('TOTAL', 'GRAND TOTAL') or up(r[0]).endswith('TOTAL'):
            mfg = None
            continue
        if r[2]:
            mfg = up(r[2])
        design = up(r[3])
        if not design or not product or not gender or not mfg:
            continue
        pcs = [[a, b, int(round(r[j]))] for j, (a, b) in cols if isinstance(r[j], (int, float))]
        out.append({'sheetRow': i, 'names': [product, gender, mfg, design], 'pcs': pcs})
    return out


NAME_CODES = CONFIG / 'excel' / 'name-codes.json'
MASTERS = ROOT / 'tools' / 'merch-norms' / 'data' / 'masters.json'
FIELDS = {'PRODUCT': 'product', 'GENDER': 'gender', 'MFG TYPE': 'mfg', 'DESIGN': 'design'}


def save_name_codes(path):
    """The owner's code list Excel -> config/excel/name-codes.json."""
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    old = json.loads(NAME_CODES.read_text(encoding='utf-8')) if NAME_CODES.exists() else {}
    out = {'_about': 'Owner\'s code list (MFG TYPE / DESIGN master sheets + codes filled in on the first sheet), '
                     'used by norms-sheet.py for norm rows the coded Excel tree does not have. Exact names only.',
           'source': Path(path).name, 'read': date.today().isoformat(), 'filled': [], 'mfg': [], 'design': []}
    first = wb.worksheets[0]
    for r in first.iter_rows(values_only=True):
        r = list(r) + [None] * 3
        if up(r[0]) in FIELDS and r[1] and r[2] not in (None, ''):
            out['filled'].append({'field': FIELDS[up(r[0])], 'label': up(r[1]), 'code': up(r[2])})
    for keep in ('sameAs', 'rows'):
        if keep in old:
            out[keep] = old[keep]
    for sheet, key in (('MFG TYPE', 'mfg'), ('DESIGN', 'design')):
        if sheet in wb.sheetnames:
            for r in list(wb[sheet].iter_rows(values_only=True))[1:]:
                if r and r[0] not in (None, '') and r[2] not in (None, ''):
                    out[key].append({'name': up(r[0]), 'id': str(r[1]), 'code': up(r[2])})
    NAME_CODES.write_text(json.dumps(out, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    print(f"code list saved: {len(out['mfg'])} MFG, {len(out['design'])} design, {len(out['filled'])} filled -> {NAME_CODES}")


def code_finder():
    """NAME -> 'MASTER NAME-CODE' per level, from the code list and the SP master; None if no or two codes."""
    nc = json.loads(NAME_CODES.read_text(encoding='utf-8')) if NAME_CODES.exists() else {}
    masters = json.loads(MASTERS.read_text(encoding='utf-8')) if MASTERS.exists() else {}
    table = {k: {} for k in FIELDS.values()}
    master_name = {k: {up(m['code']): up(m['name']) for m in masters.get(k, [])} for k in FIELDS.values()}
    def add(key, name, code):
        table[key].setdefault(up(name), set()).add((up(code), master_name[key].get(up(code), up(name))))
    for key in FIELDS.values():
        for m in masters.get(key, []):
            add(key, m['name'], m['code'])
        for m in nc.get(key, []):
            add(key, m['name'], m['code'])
    for f in nc.get('filled', []):
        table[f['field']][up(f['label'])] = {(f['code'], master_name[f['field']].get(f['code'], up(f['label'])))}
    def find(key, name):
        hits = table[key].get(up(name), set())
        if len(hits) == 1:
            code, mname = next(iter(hits))
            return f'{mname}-{code}', None
        return None, ('two codes: ' + ', '.join(sorted(c for c, _ in hits))) if hits else 'not in code list'
    return find


def match_row(tree, names, find, filled=None):
    """Tree first, level by level; a level the tree does not have comes from the code list. Codes the
    owner filled in for this row (--fill) win."""
    filled = filled or {}
    levels, picked = ['product', 'gender', 'mfg', 'design'], []
    for depth, key in enumerate(levels):
        if filled.get(key):
            picked.append(filled[key])
            continue
        here = [t for t in tree if all(name_of(t[levels[k]]) == names[k] for k in range(depth + 1))]
        if here:
            picked.append(here[0][key])
            continue
        value, why = find(key, names[depth])
        if not value:
            return None, {'product': 'PRODUCT', 'gender': 'GENDER', 'mfg': 'MFG TYPE', 'design': 'DESIGN'}[key], why
        picked.append(value)
    return dict(zip(levels, picked)), None, None


BRANCHES = ['CHK', 'MMK', 'DLK', 'PRA', 'DRG', 'JMI', 'N18', 'GBA']
TITLES = {'gold-plain': 'Gold Plain', 'pjws': 'PJWS'}


LEVELS = [('product', 'PRODUCT'), ('gender', 'GENDER'), ('mfg', 'MFG TYPE'), ('design', 'DESIGN')]


def resolve_levels(tree, names, find):
    """Each level on its own: the coded Excel tree under the levels above (by name), else the code list.
    Returns 'NAME-CODE' or None per level."""
    out = []
    for depth, (key, _) in enumerate(LEVELS):
        here = [x for x in tree if all(name_of(x[LEVELS[k][0]]) == names[k] for k in range(depth + 1))]
        anywhere = [x for x in tree if name_of(x[key]) == names[depth]]
        hit = here[0][key] if here else (anywhere[0][key] if anywhere else find(key, names[depth])[0])
        out.append(hit)
    return out


def write_unmatched(unmatched, trees, find, out):
    """One row per sheet line that did not match (the same line across showroom tabs joined), with a
    code column per level: filled where a code is known, yellow and empty where the owner must fill it.
    Sheet 2 lists the SP master codes to pick from. Read back with --fill."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    grouped = {}
    for u in unmatched:
        k = (u['collection'], tuple(u['names']))
        g = grouped.setdefault(k, {'collection': u['collection'], 'names': u['names'], 'rows': {}, 'pcs': {}})
        g['rows'].setdefault(u['row'], []).append(u['branch'])
        g['pcs'][u['branch']] = g['pcs'].get(u['branch'], 0) + u['pcs']

    wb = Workbook()
    ws = wb.active
    ws.title = 'Naam nahi mile'
    ws.append(['Norms sheet (CATEGORY UPDATE) ki woh rows jinka code na coded Excel se mila na code list se. Inke norms abhi Not set hain.'])
    ws.append(['Peele khaane mein code bharo (sirf code, jaise DG, ya NAAM-CODE). Code "Master codes" sheet se lo. '
               'Bhari hui file wapas do: yeh norms bhi lag jayenge.'])
    ws.append([f'Bana: {date.today().isoformat()} · {len(grouped)} rows · pcs = sheet ke PCS (sab slabs jod kar)'])
    ws.append([])
    head = ['Collection', 'Product', 'Gender', 'MFG type', 'Design', 'Sheet row', 'Kahan farak',
            'Product code', 'Gender code', 'MFG code', 'Design code'] + [f'{b} pcs' for b in BRANCHES] + ['Total pcs']
    ws.append(head)
    hr = ws.max_row
    yellow, green = PatternFill('solid', fgColor='FFE699'), PatternFill('solid', fgColor='E2EFDA')
    order = sorted(grouped.values(), key=lambda g: (g['collection'] != 'gold-plain', g['names']))
    for g in order:
        codes = resolve_levels(trees[g['collection']], g['names'], find)
        missing = [label for (key, label), c in zip(LEVELS, codes) if not c]
        rows = ', '.join(str(r) if len(b) == len(BRANCHES) else f"{r} ({'/'.join(b)})" for r, b in sorted(g['rows'].items()))
        pcs = [g['pcs'].get(b) for b in BRANCHES]
        ws.append([TITLES.get(g['collection'], g['collection']), *g['names'], rows, ', '.join(missing), *codes,
                   *pcs, sum(p for p in pcs if p)])
        for k, c in enumerate(codes):
            ws.cell(row=ws.max_row, column=8 + k).fill = green if c else yellow
        ws.cell(row=ws.max_row, column=7).font = Font(bold=True, color='A3361F')
    bold, fill = Font(bold=True, color='FFFFFF'), PatternFill('solid', fgColor='1F4E3D')
    ws['A1'].font = Font(bold=True, size=12)
    for c in ws[hr]:
        c.font, c.fill = bold, fill
        c.alignment = Alignment(wrap_text=True, vertical='center')
    for i, w in enumerate([11, 14, 10, 18, 26, 14, 18, 16, 14, 18, 22] + [9] * len(BRANCHES) + [10], start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = ws.cell(row=hr + 1, column=6)
    ws.auto_filter.ref = f'A{hr}:{get_column_letter(len(head))}{ws.max_row}'

    masters = json.loads(MASTERS.read_text(encoding='utf-8')) if MASTERS.exists() else {}
    ms = wb.create_sheet('Master codes')
    ms.append(['SP master (dbo.SP_GET_PRODUCT_MAPPING_MASTERS), sirf active'])
    ms.append([])
    col = 1
    for key, label in LEVELS:
        items = sorted((m for m in masters.get(key, []) if m.get('active', True)), key=lambda m: m['name'])
        ms.cell(row=3, column=col, value=f'{label} NAME').font = bold
        ms.cell(row=3, column=col + 1, value='CODE').font = bold
        ms.cell(row=3, column=col).fill = ms.cell(row=3, column=col + 1).fill = fill
        for n, m in enumerate(items, start=4):
            ms.cell(row=n, column=col, value=m['name'])
            ms.cell(row=n, column=col + 1, value=m['code'])
        ms.column_dimensions[get_column_letter(col)].width = 28
        ms.column_dimensions[get_column_letter(col + 1)].width = 8
        col += 3
    ms.freeze_panes = 'A4'
    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)
    return len(grouped)


def read_fill(path):
    """The not-matched Excel with codes filled in -> per-row codes in name-codes.json ("rows")."""
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb['Naam nahi mile']
    rows = list(ws.iter_rows(values_only=True))
    hi = next(i for i, r in enumerate(rows) if r and r[0] == 'Collection')
    masters = json.loads(MASTERS.read_text(encoding='utf-8')) if MASTERS.exists() else {}
    by_code = {key: {up(m['code']): up(m['name']) for m in masters.get(key, [])} for key, _ in LEVELS}
    cids = {v: k for k, v in TITLES.items()}
    nc = json.loads(NAME_CODES.read_text(encoding='utf-8')) if NAME_CODES.exists() else {}
    keep = {(r['collection'], tuple(r['names'])): r for r in nc.get('rows', [])}
    bad = []
    for r in rows[hi + 1:]:
        if not r or not r[0]:
            continue
        cid, names = cids.get(r[0], r[0]), [up(v) for v in r[1:5]]
        codes = {}
        for k, (key, label) in enumerate(LEVELS):
            v = up(r[7 + k])
            if not v:
                continue
            code = code_of(v) if '-' in v else v
            if code not in by_code[key]:
                bad.append(f'{" / ".join(names)}: {label} code {code} is not in the SP master')
                continue
            codes[key] = f'{by_code[key][code]}-{code}'
        if codes:
            keep[(cid, tuple(names))] = {'collection': cid, 'names': names, **codes}
    nc['rows'] = list(keep.values())
    NAME_CODES.write_text(json.dumps(nc, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    print(f"filled codes read: {len(nc['rows'])} rows -> {NAME_CODES}")
    for b in bad:
        print('! ' + b)


def write_matched(norms, divisions, out):
    """One row per matched sheet line: where it goes on the page (category, MFG, design by code) and the
    pieces per showroom (all its slabs added)."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    labels = {(c['id'], up(d['product']), up(d['gender'])): d['label'] for c in divisions['collections'] for d in c['divisions']}
    grouped = {}
    for cid, by_branch in norms.items():
        for branch, rows in by_branch.items():
            for r in rows:
                k = (cid, r['product'], r['gender'], r['mfg'], r['design'])
                g = grouped.setdefault(k, {'rows': set(), 'pcs': {}, 'via': r.get('via', 'tree')})
                g['rows'].add(r['sheetRow'])
                g['pcs'][branch] = g['pcs'].get(branch, 0) + sum(p for _, _, p in r['pcs'])
    wb = Workbook()
    ws = wb.active
    ws.title = 'Norms lag gaye'
    ws.append(['Norms sheet (CATEGORY UPDATE) ki woh rows jo code se jud kar Merch Norms page pe lag gayi. '
               'Page pe: collection -> category tile -> MFG type filter -> har showroom ka Norm.'])
    ws.append([f'Bana: {date.today().isoformat()} · {len(grouped)} rows · pcs = us showroom ke sab slabs jod kar'])
    ws.append([])
    head = ['Collection', 'Page category', 'Product', 'Gender', 'MFG type', 'Design', 'Sheet row', 'Code kahan se'] + \
           [f'{b} pcs' for b in BRANCHES] + ['Total pcs']
    ws.append(head)
    hr = ws.max_row
    for (cid, product, gender, mfg, design), g in sorted(grouped.items(), key=lambda kv: (kv[0][0] != 'gold-plain', kv[0][1:])):
        label = labels.get((cid, code_of(product), code_of(gender)), f'{name_of(product)} {name_of(gender)} · auto')
        pcs = [g['pcs'].get(b) for b in BRANCHES]
        ws.append([TITLES.get(cid, cid), label, product, gender, mfg, design, ', '.join(map(str, sorted(g['rows']))),
                   'coded Excel' if g['via'] == 'tree' else 'code list (naya)', *pcs, sum(p for p in pcs if p)])
    bold, fill = Font(bold=True, color='FFFFFF'), PatternFill('solid', fgColor='1F4E3D')
    ws['A1'].font = Font(bold=True, size=12)
    for c in ws[hr]:
        c.font, c.fill = bold, fill
        c.alignment = Alignment(wrap_text=True, vertical='center')
    for i, w in enumerate([11, 22, 18, 14, 18, 26, 10, 16] + [9] * len(BRANCHES) + [10], start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = ws.cell(row=hr + 1, column=7)
    ws.auto_filter.ref = f'A{hr}:{get_column_letter(len(head))}{ws.max_row}'
    wb.save(out)
    return len(grouped)


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    apply = '--apply' in sys.argv
    if '--codes' in sys.argv:
        save_name_codes(sys.argv[sys.argv.index('--codes') + 1])
    if '--fill' in sys.argv:
        read_fill(sys.argv[sys.argv.index('--fill') + 1])
    find = code_finder()
    nc = json.loads(NAME_CODES.read_text(encoding='utf-8')) if NAME_CODES.exists() else {}
    filled_rows = {(r['collection'], tuple(r['names'])): r for r in nc.get('rows', [])}
    same_as = nc.get('sameAs', {})
    def same(names, cid):
        """All-collection rules first, then the collection's own (sameAs[cid])."""
        names = [same_as.get(key, {}).get(n, n) for (key, _), n in zip(LEVELS, names)]
        own = same_as.get(cid, {})
        return [own.get(key, {}).get(n, n) for (key, _), n in zip(LEVELS, names)]
    wb = openpyxl.load_workbook(sys.argv[1], data_only=True, read_only=True)
    divisions = json.loads((CONFIG / 'divisions.json').read_text(encoding='utf-8'))
    trees = {cid: json.loads((CONFIG / 'excel' / f).read_text(encoding='utf-8')) for cid, f in COLLECTIONS.values()}
    lookup = {cid: {(name_of(t['product']), name_of(t['gender']), name_of(t['mfg']), name_of(t['design'])): t
                    for t in tree} for cid, tree in trees.items()}

    norms = {cid: {} for cid, _ in COLLECTIONS.values()}
    unmatched = []
    for ws in wb.worksheets:
        m = re.match(r'\s*(.+?)\s+NORMS\s*-\s*(\w+)\s*$', ws.title, re.I)
        if not m or up(m.group(1)) not in COLLECTIONS:
            print(f'skip tab "{ws.title}"')
            continue
        cid, branch = COLLECTIONS[up(m.group(1))][0], up(m.group(2))
        if branch not in BRANCHES:   # a new showroom's tab (e.g. MC3) is read like the others
            BRANCHES.append(branch)
        for row in read_tab(ws):
            row['names'] = same(row['names'], cid)
            t, via = lookup[cid].get(tuple(row['names'])), 'tree'
            if not t:
                t, level, why = match_row(trees[cid], row['names'], find, filled_rows.get((cid, tuple(row['names']))))
                via = 'code list'
            if not t:
                unmatched.append({'tab': ws.title, 'collection': cid, 'branch': branch, 'row': row['sheetRow'], 'names': row['names'],
                                  'level': level, 'why': why, 'pcs': sum(p for _, _, p in row['pcs'])})
                continue
            norms[cid].setdefault(branch, []).append({'sheetRow': row['sheetRow'], 'product': t['product'], 'gender': t['gender'],
                                                      'mfg': t['mfg'], 'design': t['design'], 'via': via, 'pcs': row['pcs']})

    # Slabs: per division (product code x gender code), the slabs with a non-zero norm in any showroom.
    changes = []
    for coll in divisions['collections']:
        cid = coll['id']
        if cid not in norms:
            continue
        used = {}
        for rows in norms[cid].values():
            for r in rows:
                key = (code_of(r['product']), code_of(r['gender']))
                used.setdefault(key, set()).update((a, b) for a, b, p in r['pcs'] if p)
        for d in coll['divisions']:
            key = (up(d['product']), up(d['gender']))
            if not used.get(key):
                continue
            page = [tuple(s) for s in d.get('slabs') or coll['defaultSlabs']]
            sheet = sorted(used[key])
            if all(s in page for s in sheet):
                continue
            if any(a[1] > b[0] for a, b in zip(sheet, sheet[1:])):
                changes.append((cid, d['label'], page, None, f'sheet slabs overlap {sheet}; page slabs kept'))
                continue
            new = []
            if page[0][0] < sheet[0][0]:
                new.append((page[0][0], sheet[0][0]))
            for s in sheet:
                if new and new[-1][1] < s[0]:
                    new.append((new[-1][1], s[0]))
                new.append(s)
            if page[-1][1] > new[-1][1]:
                new.append((new[-1][1], page[-1][1]))
            changes.append((cid, d['label'], page, new, None))
            d['slabs'] = [list(s) for s in new]

    result = {
        '_about': ('Norms per showroom from the owner\'s "CATEGORY UPDATE" Google Sheet (one tab per collection x showroom). '
                   'Made by tools/merch-norms/norms-sheet.py: each row\'s NAME-CODE comes from the coded Excel tree '
                   '(config/excel); rows not in that tree are under "unmatched" and are not used. pcs = [from g, to g, pieces] '
                   'as in the sheet; the build adds them into the division\'s slabs and joins rows by code -> master ID.'),
        'source': {'sheet': 'CATEGORY UPDATE', 'googleSheetId': SHEET_ID, 'read': date.today().isoformat()},
        'collections': norms,
        'unmatched': unmatched,
    }
    (CONFIG / 'norms.json').write_text(json.dumps(result, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    for cid, by_branch in norms.items():
        print(f'{cid}: ' + ', '.join(f'{b} {len(rows)} rows / {sum(p for r in rows for _, _, p in r["pcs"])} pcs'
                                       for b, rows in by_branch.items()))
    print(f'unmatched rows: {len(unmatched)} (all tabs)')
    out = ROOT / 'stock-mapping' / f'Norms - naam nahi mile {date.today().isoformat()}.xlsx'
    print(f'not-matched Excel: {write_unmatched(unmatched, trees, find, out)} rows -> {out}')
    out = ROOT / 'stock-mapping' / f'Norms - lag gaye {date.today().isoformat()}.xlsx'
    print(f'matched Excel: {write_matched(norms, divisions, out)} rows -> {out}')
    for cid, label, page, new, note in changes:
        print(f'slabs {cid} {label}: {page} -> {new if new else note}')

    if apply and any(new for *_, new, _ in changes):
        text = (CONFIG / 'divisions.json').read_text(encoding='utf-8')
        for cid, label, page, new, note in changes:
            if not new:
                continue
            start = text.index(f'"id": "{cid}"')
            end = text.find('"id": "', start + 10)
            end = len(text) if end < 0 else end
            block = text[start:end]
            pat = re.compile(r'("label": "' + re.escape(label) + r'", "slabs": )\[\[.*?\]\]')
            if len(pat.findall(block)) != 1:
                raise SystemExit(f'divisions.json: {cid} {label} slabs not found exactly once')
            fmt = lambda v: str(int(v)) if float(v).is_integer() else str(v)
            block = pat.sub(lambda mm: mm.group(1) + '[' + ', '.join(f'[{fmt(a)}, {fmt(b)}]' for a, b in new) + ']', block)
            text = text[:start] + block + text[end:]
        (CONFIG / 'divisions.json').write_text(text, encoding='utf-8', newline='\n')
        print('divisions.json slabs updated')


if __name__ == '__main__':
    main()
