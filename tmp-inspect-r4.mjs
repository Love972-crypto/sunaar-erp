import fs from 'fs';

const p = 'D:/Apps/Sunaar The Jeweller ERP/web/test/design-r4-g3.test.mjs';
let t = fs.readFileSync(p, 'utf8');

const start = t.indexOf("Today's work");
console.log(JSON.stringify(t.slice(start - 200, start + 350)));

const call = t.indexOf('Call panel: the task');
console.log('---');
console.log(JSON.stringify(t.slice(call - 220, call + 80)));
