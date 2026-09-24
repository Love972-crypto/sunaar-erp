import fs from 'fs';
const t = fs.readFileSync('D:/Apps/Sunaar The Jeweller ERP/tmp-out.txt', 'utf8');
const names = [...t.matchAll(/test at[^\n]+\n[^\n]*\n([^\n]+)/g)].map((m) => m[1].replace(/^.\s*/, '').trim());
// also try fail markers
const alt = [...t.matchAll(/\u2716 ([^\(]+)/g)].map((m) => m[1].trim());
const alt2 = [...t.matchAll(/× ([^\(]+)/g)].map((m) => m[1].trim());
const alt3 = [...t.matchAll(/failing tests:[\s\S]*?(?=ℹ|$)/)].map((m) => m[0]);
console.log('names', names.slice(0, 40));
console.log('alt', alt.slice(0, 40));
// Extract from "test at test\file:line" blocks
const blocks = [...t.matchAll(/test at (test\\[^\n]+)\n[^\n]+\n([^\n]+)/g)];
console.log('blocks', blocks.length);
blocks.forEach((b) => console.log(b[1], '::', b[2].slice(0, 100)));
