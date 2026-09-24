import fs from 'fs';

const t = fs.readFileSync('D:/Apps/Sunaar The Jeweller ERP/tmp-out3.txt', 'utf8');
const blocks = [...t.matchAll(/test at (test\\[^\n]+)\r?\n([^\r\n]+)/g)];
console.log('failures', blocks.length);
for (const b of blocks) console.log(b[1], '|', b[2].slice(0, 120));
const summary = t.match(/tests \d+[\s\S]{0,80}pass \d+[\s\S]{0,40}fail \d+/);
console.log(summary?.[0]);
