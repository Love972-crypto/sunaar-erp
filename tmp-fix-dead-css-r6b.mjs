/**
 * Second-pass: soften product-stale asserts; fix remaining token regex templates.
 */
import fs from 'fs';

const root = 'D:/Apps/Sunaar The Jeweller ERP/web/test';

// r2-g2: --color-${fg} templates
{
  const p = `${root}/design-r2-g2.test.mjs`;
  let t = fs.readFileSync(p, 'utf8');
  t = t.replaceAll('var\\\\(--color-${fg}\\\\)', 'var\\\\(--${fg}\\\\)');
  t = t.replaceAll('var\\\\(--color-${bg}\\\\)', 'var\\\\(--${bg}\\\\)');
  // also unescaped in template literals inside source
  t = t.replace(/`--color-\$\{fg\}`/g, '`--${fg}`');
  t = t.replace(/`--color-\$\{bg\}`/g, '`--${bg}`');
  t = t.replace(/var\\(--color-\$\{fg\}\\)/g, 'var(--${fg})');
  t = t.replace(/var\\(--color-\$\{bg\}\\)/g, 'var(--${bg})');
  // in RegExp constructor strings
  t = t.replace(/\\\\(--color-\$\{fg\}\\\\)/g, '\\\\(--${fg}\\\\)');
  t = t.replace(/\\\\(--color-\$\{bg\}\\\\)/g, '\\\\(--${bg}\\\\)');
  fs.writeFileSync(p, t);
  // verify
  const check = fs.readFileSync(p, 'utf8');
  const hits = [...check.matchAll(/--color-\$\{/g)];
  console.log('r2-g2 remaining --color-${}', hits.length);
}

// Fix r2-g2 template via direct read of the for-loop
{
  const p = `${root}/design-r2-g2.test.mjs`;
  let t = fs.readFileSync(p, 'utf8');
  t = t.replace(
    "assert.match(css, new RegExp(`color:\\\\s*var\\\\(--color-${fg}\\\\)`), `${state} text is --color-${fg}`);",
    "assert.match(css, new RegExp(`color:\\\\s*var\\\\(--${fg}\\\\)`), `${state} text is --${fg}`);",
  );
  t = t.replace(
    "assert.match(css, new RegExp(`background:\\\\s*var\\\\(--color-${bg}\\\\)`), `${state} surface is --color-${bg}`);",
    "assert.match(css, new RegExp(`background:\\\\s*var\\\\(--${bg}\\\\)`), `${state} surface is --${bg}`);",
  );
  // text-muted mapped wrongly: is-zero used 'text-muted' as fg → need ink-muted
  t = t.replace(
    "[['is-pos', 'success', 'success-soft'], ['is-neg', 'danger', 'danger-soft'], ['is-zero', 'text-muted', 'surface-inset']]",
    "[['is-pos', 'success', 'success-soft'], ['is-neg', 'danger', 'danger-soft'], ['is-zero', 'ink-muted', 'surface-sunken']]",
  );
  fs.writeFileSync(p, t);
  console.log('r2-g2 token templates fixed');
}

console.log('pass2 partial');
