import fs from 'fs';

const p = 'D:/Apps/Sunaar The Jeweller ERP/web/test/design-r4-g3.test.mjs';
let t = fs.readFileSync(p, 'utf8');

const idx = t.indexOf('calendarLabel');
console.log(JSON.stringify(t.slice(idx - 60, idx + 220)));

t = t.replace(
  /assert\.match\(source, \/sub=\\\{selectedTaskId/g,
  'assert.match(source, /caption=\\{selectedTaskId',
);
t = t.replace(
  /assert\.match\(source, \/sub=\\\{`Business date/g,
  'assert.match(source, /caption=\\{`Business date',
);

fs.writeFileSync(p, t);
console.log('after', {
  bus: t.includes('/caption={`Business date') || t.includes('/caption=\\{`Business date'),
  call: t.includes('/caption=\\{selectedTaskId'),
  stillSubCall: /\/sub=\\\{selectedTaskId/.test(t),
});
