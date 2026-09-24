import fs from 'fs';

const p = 'D:/Apps/Sunaar The Jeweller ERP/web/test/design-r4-g3.test.mjs';
let t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

// Inside test regex literals the source has escaped parens: var\(--token\)
t = t.replace(/var\\\(--color-provenance\\\)/g, 'var\\(--brand-ink\\)');
t = t.replace(/var\\\(--color-text-muted\\\)/g, 'var\\(--ink-muted\\)');

t = t.replace(/sub="Within your access · India time" subTone="provenance"/g,
  'caption="Within your access · India time" subTone="provenance"');
t = t.replace(/sub=\{queueScope\} subTone="provenance"/g,
  'caption={queueScope} subTone="provenance"');
t = t.replace(/sub=\{\`Business date/g, 'caption={`Business date');
t = t.replace(/sub="This month's register" subTone="provenance"/g,
  'caption="This month\'s register" subTone="provenance"');
t = t.replace(/sub=\{selectedTaskId \? `Task/g, 'caption={selectedTaskId ? `Task');
t = t.replace(/sub="Newest first · earlier remarks stay"/g,
  'caption="Newest first · earlier remarks stay"');

fs.writeFileSync(p, t);
console.log({
  colorProv: (t.match(/color-provenance/g) || []).length,
  colorMuted: (t.match(/color-text-muted/g) || []).length,
  captionWithin: t.includes('caption="Within your access'),
  subWithin: t.includes('sub="Within your access'),
});
