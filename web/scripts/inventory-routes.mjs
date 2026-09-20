import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parse } = require('@babel/parser');
const root = path.resolve(import.meta.dirname, '../..');
const source = fs.readFileSync(path.join(root, 'web/src/App.jsx'), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const variables = new Map();
const imports = new Map();
function walk(node, fn) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(item => walk(item, fn)); return; }
    fn(node);
    for (const [key, value] of Object.entries(node)) if (!['loc', 'start', 'end', 'comments'].includes(key)) walk(value, fn);
}
walk(ast.program, node => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
        variables.set(node.id.name, node.init);
        walk(node.init, child => {
            if (child.type === 'CallExpression' && child.callee.type === 'Import') imports.set(node.id.name, child.arguments[0].value);
        });
    }
    if (node.type === 'ImportDeclaration') for (const specifier of node.specifiers) imports.set(specifier.local.name, node.source.value);
});
function evaluate(node) {
    if (!node) return null;
    if (node.type === 'StringLiteral') return node.value;
    if (node.type === 'Identifier') return evaluate(variables.get(node.name));
    if (node.type === 'ArrayExpression') return node.elements.flatMap(item => evaluate(item.type === 'SpreadElement' ? item.argument : item));
    return null;
}
const attribute = (node, name) => node.openingElement.attributes.find(a => a.name?.name === name)?.value;
const tag = node => node?.openingElement?.name?.name;
const records = [];
function inspect(node, inherited = []) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(item => inspect(item, inherited)); return; }
    let roles = inherited;
    if (tag(node) === 'Route') {
        const element = attribute(node, 'element')?.expression;
        const components = [];
        let redirect = null;
        walk(element, child => {
            if (tag(child) === 'ProtectedRoute') roles = evaluate(attribute(child, 'roles')?.expression) || roles;
            if (tag(child) === 'Navigate') redirect = attribute(child, 'to')?.value || '[role dependent]';
            const name = tag(child);
            if (name && imports.get(name)?.startsWith('./pages/')) components.push({ name, file: `web/src/${imports.get(name).slice(2)}` });
        });
        const route = attribute(node, 'path')?.value;
        if (route) records.push({ route, roles: [...new Set(roles)], components, redirect, line: node.loc.start.line });
        for (const child of node.children || []) inspect(child, roles);
        return;
    }
    for (const [key, value] of Object.entries(node)) if (!['loc', 'start', 'end', 'comments'].includes(key)) inspect(value, roles);
}
inspect(ast.program);
const output = path.join(root, 'docs/implementation');
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'route-inventory.json'), JSON.stringify(records, null, 2) + '\n');
const active = records.filter(row => row.components.length);
const rows = active.map(row => `| ${row.route} | ${row.roles.join(', ') || 'Public'} | ${row.components.map(c => `[${c.name}](../../${c.file})`).join(', ')} | Pending module/state review |`);
fs.writeFileSync(path.join(output, 'SCREEN_COVERAGE.md'), `# Screen and role coverage\n\nGenerated from App.jsx by web/scripts/inventory-routes.mjs. ${records.length} route entries, ${active.length} active page entries, ${new Set(active.flatMap(r => r.components.map(c => c.file))).size} page components. Parameterized routes require their category/view variants as well. Routes and role gates are statically inventoried, not evidence of functional completion. Shared shell checks do not verify page content.\n\nPer-module evidence is maintained in MASTER_TRACKER.md and the audit documents; browser results live in evidence/. Customer and order writes use isolated fixtures only.\n\n| Route | Allowed frontend roles | Page source | Verification |\n|---|---|---|---|\n${rows.join('\n')}\n\nRedirects, retired aliases and fallback routes are recorded in route-inventory.json. Full role-specific data reconciliation, nested forms, exports and live-data checks remain tracked work.\n`);
console.log(JSON.stringify({ routes: records.length, active: active.length, pageComponents: new Set(active.flatMap(r => r.components.map(c => c.file))).size }));
