import fs from 'fs';

const p = 'D:/Apps/Sunaar The Jeweller ERP/web/test/design-r4-g3.test.mjs';
let t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

t = t.replace(/var\\\(--color-provenance\\\)/g, 'var\\(--brand-ink\\)');
t = t.replace(/var\\\(--color-text-muted\\\)/g, 'var\\(--ink-muted\\)');

// Source assertions still say sub= ; page uses caption=
t = t.replace(
  'assert.match(source, /sub="Within your access · India time" subTone="provenance"/, \'Customer context: the access scope\');',
  'assert.match(source, /caption="Within your access · India time" subTone="provenance"/, \'Customer context: the access scope\');',
);
t = t.replace(
  'assert.match(source, /sub=\\{queueScope\\} subTone="provenance"/, \'My queue: the scope line\');',
  'assert.match(source, /caption=\\{queueScope\\} subTone="provenance"/, \'My queue: the scope line\');',
);
t = t.replace(
  'assert.match(source, /sub={`Business date \\${calendarLabel(workData?.business_date || businessDay())} · India time`} subTone="provenance"/,\n        "Today\'s work: the business date");',
  'assert.match(source, /caption={`Business date \\${calendarLabel(workData?.business_date || businessDay())} · India time`} subTone="provenance"/,\n        "Today\'s work: the business date");',
);
t = t.replace(
  'assert.match(source, /sub="This month\'s register" subTone="provenance"/, \'Kitty callbacks: the register window\');',
  'assert.match(source, /caption="This month\'s register" subTone="provenance"/, \'Kitty callbacks: the register window\');',
);
t = t.replace(
  'assert.match(source, /sub={selectedTaskId ? `Task [^`]*India time` : \'India time\'} subTone="provenance"/,\n        \'Call panel: the task and the clock\');',
  'assert.match(source, /caption={selectedTaskId ? `Task [^`]*India time` : \'India time\'} subTone="provenance"/,\n        \'Call panel: the task and the clock\');',
);
t = t.replace(
  "const remarks = source.indexOf('sub=\"Newest first · earlier remarks stay\"');",
  "const remarks = source.indexOf('caption=\"Newest first · earlier remarks stay\"');",
);

fs.writeFileSync(p, t);
console.log({
  colorProv: (t.match(/color-provenance/g) || []).length,
  captionWithin: t.includes('caption="Within your access'),
  subWithin: t.includes('/sub="Within your access'),
  snippet: t.slice(t.indexOf('the Calling workspace passes'), t.indexOf('the Calling workspace passes') + 900),
});
