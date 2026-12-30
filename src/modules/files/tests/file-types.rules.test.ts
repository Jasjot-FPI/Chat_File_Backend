import assert from 'node:assert/strict';
import { test } from '@jest/globals';
import { normalizeItemName, previewKindFor, requireSupportedType } from '../file-types.js';

test('type is decided by a known extension plus matching content', () => {
  assert.equal(requireSupportedType('Report.PDF').matches(Buffer.from('%PDF-1.7')), true);
  assert.equal(requireSupportedType('report.pdf').matches(Buffer.from('MZ-not-a-pdf')), false);
  assert.equal(requireSupportedType('notes.txt').matches(Buffer.from([0x41, 0x00])), false);
});

test('executable, browser-active and extensionless files are refused', () => {
  for (const name of ['page.html', 'icon.svg', 'run.exe', 'noextension', 'pdf.', 'x.constructor']) {
    assert.throws(() => requireSupportedType(name), { code: 'UNSUPPORTED_FILE_TYPE' });
  }
});

test('names that look like paths or hide characters are refused', () => {
  for (const name of ['', '  ', '.', '..', '../secret.txt', 'a\\b.txt', 'a\u0000.txt', 'gpj.\u202Eexe', 'x'.repeat(201)]) {
    assert.throws(() => normalizeItemName(name), { code: 'INVALID_NAME' });
  }
  assert.equal(normalizeItemName('  रिपोर्ट 2026.pdf '), 'रिपोर्ट 2026.pdf');
});

test('only previewable formats report a preview kind', () => {
  assert.equal(previewKindFor('image/png'), 'image');
  assert.equal(previewKindFor('application/zip'), null);
});
