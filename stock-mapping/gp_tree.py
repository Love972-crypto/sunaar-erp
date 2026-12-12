import sys, re, json, collections
S = sys.argv[1]
src = open(f'{S}/bangle_map.py', encoding='utf-8').read().split("code = lambda")[0]
ns = {}; exec(src.replace("S = sys.argv[1]; OUT = sys.argv[2]", ""), ns)
code = lambda v: (m.group(1) if (m := re.search(r'-\s*([A-Z0-9]+)\s*$', (v or '').strip().upper())) else '')
tree, cur = [], ['', '', '']
for p, g, mf, d in ns['read_sheet'](f'{S}/mapxl/map5.xlsx', 'GOLD PLAIN'):
    if not any([p, g, mf, d]): continue
    if p: cur = [p, '', '']
    if g: cur[1] = g; cur[2] = ''
    if mf: cur[2] = mf
    tree.append({'product': cur[0], 'gender': cur[1], 'mfg': cur[2], 'design': d})
json.dump(tree, open(f'{S}/gp_tree.json', 'w', encoding='utf-8'), indent=1)
by = collections.OrderedDict()
for t in tree: by.setdefault(t['product'], collections.OrderedDict()).setdefault(t['gender'], collections.OrderedDict()).setdefault(t['mfg'], []).append(t['design'])
for p, gs in by.items():
    print(p)
    for g, ms in gs.items():
        for m, ds in ms.items(): print(f'   {g:<14} {m:<16} {", ".join(d for d in ds if d)}')
print(len(tree), 'rows', len(by), 'products')
