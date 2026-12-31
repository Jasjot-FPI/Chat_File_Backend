import assert from 'node:assert/strict';
import { test } from '@jest/globals';
import { detectMimeType, normalizeItemName, previewKindFor } from '../file-types.js';

test('type is decided by a known extension plus matching content', () => {
  assert.equal(detectMimeType('Report.PDF', Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(detectMimeType('report.pdf', Buffer.from('MZ-not-a-pdf')), 'application/octet-stream');
  assert.equal(detectMimeType('notes.txt', Buffer.from([0x41, 0x00])), 'application/octet-stream');
});

test('audio and video are recognised by their content', () => {
  const mp4 = Buffer.from('....ftypisom');
  assert.equal(detectMimeType('a.mp4', mp4), 'video/mp4');
  assert.equal(detectMimeType('a.m4a', mp4), 'audio/mp4');
  assert.equal(detectMimeType('a.weba', Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), 'audio/webm');
  assert.equal(detectMimeType('a.mp3', Buffer.from([0xff, 0xfb])), 'audio/mpeg');
  assert.equal(detectMimeType('a.wav', Buffer.from('RIFF....WAVE')), 'audio/wav');
  assert.equal(detectMimeType('a.mp4', Buffer.from('<script>')), 'application/octet-stream');
  assert.equal(previewKindFor('video/mp4'), null);
});

test('executable, browser-active and extensionless files are accepted without a preview', () => {
  for (const name of ['page.html', 'icon.svg', 'run.exe', 'noextension', 'pdf.', 'x.constructor']) {
    const mimeType = detectMimeType(name, Buffer.from('<script>1</script>'));
    assert.equal(mimeType, 'application/octet-stream');
    assert.equal(previewKindFor(mimeType), null);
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
