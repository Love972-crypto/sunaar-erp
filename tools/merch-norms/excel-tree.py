"""Reads one sheet of the "NEW CATEGORY UPDATE" Excel into a flat tree (JSON).

The sheet has four columns: PRODUCT / GENDER / MFG TYPE / DESIGN, each "NAME-CODE";
a blank cell means "same as above". The tree is used by build-data.mjs only to
flag whether a stock combination is in the Excel. Standard library only.

Run: python -I tools/merch-norms/excel-tree.py "<file.xlsx>" "PJWS" stock-mapping/pjws-codes.json
"""
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}


def read_sheet(path, name):
    z = zipfile.ZipFile(path)
    strings = [''.join(t.text or '' for t in si.iter('{%s}t' % NS['m']))
               for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si', NS)]
    wb = ET.fromstring(z.read('xl/workbook.xml'))
    rel = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
    sheets = list(wb.find('m:sheets', NS))
    sheet = next((s for s in sheets if s.get('name').strip().upper() == name.strip().upper()), None)
    if sheet is None:
        raise SystemExit(f'Sheet "{name}" not found; the file has: {[s.get("name") for s in sheets]}')
    target = rel[sheet.get('{%s}id' % NS['r'])].lstrip('/')
    target = target if target.startswith('xl/') else 'xl/' + target
    rows = []
    for row in ET.fromstring(z.read(target)).iter('{%s}row' % NS['m']):
        cells = {}
        for c in row.findall('m:c', NS):
            col = re.match(r'[A-Z]+', c.get('r')).group(0)
            v = c.find('m:v', NS)
            cells[col] = strings[int(v.text)] if c.get('t') == 's' and v is not None else (v.text if v is not None else '')
        rows.append([str(cells.get(col, '')).strip() for col in 'ABCD'])
    return rows[1:]          # first row is the header


def main():
    path, sheet, out = sys.argv[1], sys.argv[2], sys.argv[3]
    code = lambda v: (m.group(1) if (m := re.search(r'-\s*([A-Z0-9]+)\s*$', (v or '').strip().upper())) else '')
    tree, cur = [], ['', '', '']
    for product, gender, mfg, design in read_sheet(path, sheet):
        if not any([product, gender, mfg, design]):
            continue
        if product:
            cur = [product, '', '']
        if gender:
            cur[1], cur[2] = gender, ''
        if mfg:
            cur[2] = mfg
        row = {'product': cur[0], 'gender': cur[1], 'mfg': cur[2], 'design': design}
        row['key'] = '/'.join(code(row[f]) for f in ('product', 'gender', 'mfg', 'design'))
        tree.append(row)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(tree, f, indent=1)
    print(f'{sheet}: {len(tree)} rows, {len({t["product"] for t in tree})} products -> {out}')


main()
