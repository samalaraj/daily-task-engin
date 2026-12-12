// Contacts helpers (logic/contacts.ts) and the QR code for the digital card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageTier, allContactsVCard, cleanDictatedPhone, contactVCard, formatLocalNumber, joinPhone, myCardVCard, parseCardText, splitPhone, whatsappNumber } from '../src/logic/contacts';
import { qrMatrix } from '../src/logic/qr';

test('phone numbers keep their country code and are grouped like 98765 43210', () => {
  assert.equal(formatLocalNumber('9876543210'), '98765 43210');
  assert.equal(formatLocalNumber('nine eight seven six five four three two one zero'), '98765 43210');
  assert.equal(cleanDictatedPhone('oh four oh'), '040');
  assert.equal(formatLocalNumber('040 2345 6789'), '040 2345 6789');
  assert.equal(joinPhone('91', '9876543210'), '+91 98765 43210');
  assert.equal(joinPhone('1', ''), null);
  assert.deepEqual(splitPhone('+91 98765 43210'), { cc: '91', num: '98765 43210' });
  assert.deepEqual(splitPhone('+971 50 123 4567'), { cc: '971', num: '50 123 4567' });
  assert.deepEqual(splitPhone('+919876543210'), { cc: '91', num: '98765 43210' });
  assert.deepEqual(splitPhone('98765 43210'), { cc: '91', num: '98765 43210' });
  assert.deepEqual(splitPhone(null), { cc: '91', num: '' });
  assert.equal(whatsappNumber('+91 98765 43210'), '919876543210');
});

test('contact cards (vCard) for one person, everyone, and my own card', () => {
  const v = contactVCard({ name: 'Ravi, Kumar', company: 'Agro; Ltd', phone: '+91 98765 43210', email: 'r@x.in', notes: 'met at expo' });
  assert.match(v, /^BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ravi\\, Kumar/);
  assert.ok(v.includes('ORG:Agro\\; Ltd'));
  assert.match(v, /TEL;TYPE=CELL:\+91 98765 43210/);
  assert.match(v, /END:VCARD$/);
  const all = allContactsVCard([{ name: 'A' }, { name: 'B' }] as never);
  assert.equal(all.match(/BEGIN:VCARD/g)?.length, 2);
  const mine = myCardVCard({ name: 'Raj', phone: '+91 90000 00000', email: 'login@x.in', card_company: 'Revalsys', card_title: 'Founder', card_email: null, card_linkedin: 'linkedin.com/in/raj' });
  assert.match(mine, /TITLE:Founder/);
  assert.match(mine, /EMAIL:login@x.in/);
  assert.match(mine, /URL:https:\/\/linkedin.com\/in\/raj/);
});

test('reading a business card picks out name, company, phone and email', () => {
  const p = parseCardText('Suresh Reddy\nGreen Fields Agro\n+91 98480 12345\nsuresh@greenfields.in\nwww.greenfields.in');
  assert.deepEqual(p, { name: 'Suresh Reddy', company: 'Green Fields Agro', phone: '+91 98480 12345', email: 'suresh@greenfields.in' });
});

test('backlog age: aging after 3 days, overdue after 7, stale after 14', () => {
  const now = Date.parse('2030-01-20T12:00:00Z');
  assert.equal(ageTier('2030-01-19 10:00:00', now).label, null);
  assert.equal(ageTier('2030-01-16 10:00:00', now).label, 'aging');
  assert.equal(ageTier('2030-01-12T10:00:00Z', now).label, 'overdue');
  assert.deepEqual(ageTier('2030-01-01 10:00:00', now), { tier: 3, label: 'stale', days: 19 });
});

test('the digital card QR code is a square grid, and handles names in any language', () => {
  const m = qrMatrix(myCardVCard({ name: 'రాజ్', phone: '+91 90000 00000', email: null, card_company: null, card_title: null, card_email: null, card_linkedin: null }));
  assert.ok(m.length >= 21);
  assert.ok(m.every((row) => row.length === m.length));
  assert.equal(m[0][0], true, 'finder pattern corner');
});

test('a task said by voice is linked to the contact it names', async () => {
  const { contactFor } = await import('../src/logic/contacts.ts');
  const people = [{ id: 'a', name: 'Ravi Kumar' }, { id: 'b', name: 'Ravi Shankar' }, { id: 'c', name: 'Anil' }] as any;
  assert.equal(contactFor('Call Ravi Kumar', people), 'a');
  assert.equal(contactFor('Call Ravi', people), null); // two Ravis: don't guess
  assert.equal(contactFor('Meeting with Anil on Friday', people), 'c');
  assert.equal(contactFor('Buy groceries', people), null);
});
