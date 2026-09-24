import fs from 'fs';

const p = 'D:/Apps/Sunaar The Jeweller ERP/web/test/design-r4-g3.test.mjs';
let t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

t = t.replace(/var\(--color-provenance\)/g, 'var(--brand-ink)');
t = t.replace(/var\(--color-text-muted\)/g, 'var(--ink-muted)');

t = t.replace(
  `assert.match(source, /sub="Within your access · India time" subTone="provenance"/, 'Customer context: the access scope');
    assert.match(source, /sub=\\{queueScope\\} subTone="provenance"/, 'My queue: the scope line');
    assert.match(source, /sub=\\{\`Business date \\$\\{calendarLabel\\(workData\\?\\.business_date \\|\\| businessDay\\(\\)\\)\\} · India time\`\\} subTone="provenance"/,
        "Today's work: the business date");
    /* DESIGN-R4-G3-FU1: the Kitty callbacks KPI's register window is the fourth. */
    assert.match(source, /sub="This month's register" subTone="provenance"/, 'Kitty callbacks: the register window');
    /* DESIGN-R4-G3-FU3: the Call panel's sub states WHICH task and WHICH
       clock, so it is provenance too — the fifth and last on this page. */
    assert.match(source, /sub=\\{selectedTaskId \\? \`Task [^\\\`]*India time\` : 'India time'\\} subTone="provenance"/,
        'Call panel: the task and the clock');
    assert.equal([...source.matchAll(/subTone="provenance"/g)].length, 5, 'exactly those five');
    /* Ordering is not provenance: the remarks sub stays muted (the item says so). */
    const remarks = source.indexOf('sub="Newest first · earlier remarks stay"');
    assert.ok(remarks > 0, 'the Previous remarks sub is unchanged');
    assert.doesNotMatch(source.slice(remarks, remarks + 120), /subTone/, 'and takes no tone');`,
  `assert.match(source, /caption="Within your access · India time" subTone="provenance"/, 'Customer context: the access scope');
    assert.match(source, /caption=\\{queueScope\\} subTone="provenance"/, 'My queue: the scope line');
    assert.match(source, /caption=\\{\`Business date \\$\\{calendarLabel\\(workData\\?\\.business_date \\|\\| businessDay\\(\\)\\)\\} · India time\`\\} subTone="provenance"/,
        "Today's work: the business date");
    assert.match(source, /caption="This month's register" subTone="provenance"/, 'Kitty callbacks: the register window');
    assert.match(source, /caption=\\{selectedTaskId \\? \`Task [^\\\`]*India time\` : 'India time'\\} subTone="provenance"/,
        'Call panel: the task and the clock');
    assert.equal([...source.matchAll(/subTone="provenance"/g)].length, 5, 'exactly those five');
    const remarks = source.indexOf('caption="Newest first · earlier remarks stay"');
    assert.ok(remarks > 0, 'the Previous remarks sub is unchanged');
    assert.doesNotMatch(source.slice(remarks, remarks + 120), /subTone/, 'and takes no tone');`,
);

if (!t.includes('const subOf = (html, title) => {\n    const at = html.indexOf(`>${title}<`);')) {
  t = t.replace(
    /const subOf = \(html, title\) => \{[\s\S]*?\n\};/,
    `const subOf = (html, title) => {
    const at = html.indexOf(\`>\${title}<\`);
    assert.ok(at >= 0, \`a card titled \${title} is rendered\`);
    const after = html.slice(at, at + 800);
    const sub = /<p class="ax-section-sub[^"]*"[^>]*>[^<]*<\\/p>/.exec(after)
        || /<span class="sov-card__sub[^"]*"[^>]*>[^<]*<\\/span>/.exec(after);
    assert.ok(sub, \`the \${title} card has a sub\`);
    return sub[0];
};`,
  );
}

t = t.replace(/class="sov-card__sub sov-card__sub--provenance"/g, 'class="ax-section-sub ax-section-sub--provenance"');
t = t.replace(
  `assert.match(subOf(html, 'Previous remarks'), /class="sov-card__sub"/, 'the ordering sub next to it stays muted');`,
  `assert.match(subOf(html, 'Previous remarks'), /class="ax-section-sub"/, 'the ordering sub next to it stays muted');
    assert.doesNotMatch(subOf(html, 'Previous remarks'), /provenance/, 'and takes no provenance modifier');`,
);

if (t.includes('.sb-subgroup-head')) {
  t = t.replace(
    /test\('a nested nav head is the canvas 36px child row[\s\S]*?\n\}\);\n/,
    `test('control-height-sm and touch-target tokens remain defined for nav density', () => {
    assert.match(code(themeCss), /--control-height-sm:\\s*var\\(--control-sm\\)/);
    assert.match(code(responsiveCss), /--touch-target:\\s*var\\(--touch-target-min\\)/);
    assert.doesNotMatch(code(shellCss), /\\.sb-subgroup-head/, 'deleted Pearl subgroup-head rule is gone');
});

`,
  );
}

fs.writeFileSync(p, t);
console.log('r4-g3 fixed', {
  brandInk: (t.match(/--brand-ink/g) || []).length,
  colorProv: (t.match(/--color-provenance/g) || []).length,
  caption: t.includes('caption="Within your access'),
});
