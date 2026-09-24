import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMoreLinks, buildPhoneNav } from '../src/anvatrix/shellNav.js';

const user = (role) => ({ role });

test('a greeter phone has one way onto the floor', () => {
    const tabs = buildPhoneNav(user('greeter'));
    assert.deepEqual(tabs.filter((item) => item.to).map((item) => item.to), ['/floor']);
    assert.equal(tabs.some((item) => item.id === 'more'), true);
    assert.equal(buildMoreLinks(user('greeter')).some((item) => item.to === '/floor'), false);
    assert.equal(buildMoreLinks(user('greeter')).some((item) => item.to === '/floor/report'), true);
});

test('a floor manager phone opens pages that role can use', () => {
    const more = buildMoreLinks(user('floor_manager'));
    const to = more.map((item) => item.to);
    assert.equal(to.includes('/floor'), true);
    assert.equal(to.includes('/floor/report'), true);
    assert.equal(to.includes('/reports'), false);
    assert.equal(to.includes('/payments/dashboard'), false);
    assert.equal(to.includes('/vendors/list'), false);
    assert.equal(to.includes('/vendors/products'), true);
});

test('an RSO still has a Floor tab beside home', () => {
    const tabs = buildPhoneNav(user('user'));
    assert.equal(tabs.some((item) => item.to === '/floor/mine'), true);
    assert.equal(tabs.some((item) => item.to === '/dashboard'), true);
    assert.equal(tabs.some((item) => item.to === '/stock/dashboard'), false);
    const more = buildMoreLinks(user('user')).map((item) => item.to);
    assert.equal(more.includes('/reports'), false);
    assert.equal(more.includes('/floor/report'), false);
    assert.equal(more.includes('/crm/customers'), true);
    assert.equal(more.includes('/crm/follow-ups'), true);
    assert.equal(more.includes('/floor'), false);
});
