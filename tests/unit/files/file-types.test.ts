import { describe, expect, test } from '@jest/globals';
import { fileExtension, normalizeItemName, previewKindFor, requireSupportedType } from '../../../src/utils/file-types.js';

const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const office = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
const text = Buffer.from('hello');

describe('requireSupportedType', () => {
  test.each([
    ['a.pdf', 'application/pdf', Buffer.from('%PDF-1.7')],
    ['a.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ['a.jpg', 'image/jpeg', jpeg],
    ['a.jpeg', 'image/jpeg', jpeg],
    ['a.webp', 'image/webp', Buffer.from('RIFF0000WEBP')],
    ['a.gif', 'image/gif', Buffer.from('GIF89a')],
    ['a.txt', 'text/plain', text],
    ['a.md', 'text/markdown', text],
    ['a.csv', 'text/csv', text],
    ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip],
    ['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip],
    ['a.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip],
    ['a.doc', 'application/msword', office],
    ['a.xls', 'application/vnd.ms-excel', office],
    ['a.ppt', 'application/vnd.ms-powerpoint', office],
    ['a.zip', 'application/zip', zip],
  ])('%s maps to %s and checks its content', (name, mimeType, content) => {
    const type = requireSupportedType(name);
    expect(type.mimeType).toBe(mimeType);
    expect(type.matches(content)).toBe(true);
    expect(type.matches(Buffer.from([0x4d, 0x5a, 0x00]))).toBe(false);
  });

  test('a RIFF file that is not WEBP is refused', () => {
    expect(requireSupportedType('a.webp').matches(Buffer.from('RIFF0000WAVE'))).toBe(false);
  });

  test.each(['page.html', 'icon.svg', 'run.exe', 'noextension', 'pdf.', 'x.constructor'])('%s is refused', (name) => {
    expect(() => requireSupportedType(name)).toThrow(expect.objectContaining({ status: 415, code: 'UNSUPPORTED_FILE_TYPE' }));
  });
});

test('fileExtension is lower case', () => {
  expect(fileExtension('Report.Final.PDF')).toBe('.pdf');
  expect(fileExtension('README')).toBe('');
});

test.each([
  ['application/pdf', 'pdf'], ['image/jpeg', 'image'], ['text/csv', 'text'], ['application/zip', null], ['unknown/type', null],
])('preview kind for %s is %p', (mimeType, kind) => {
  expect(previewKindFor(mimeType)).toBe(kind);
});

describe('normalizeItemName', () => {
  test('trims, normalizes to NFC and accepts 200 characters', () => {
    expect(normalizeItemName('  cafe\u0301.txt ')).toBe('caf\u00e9.txt');
    expect(normalizeItemName('x'.repeat(200))).toHaveLength(200);
  });

  test.each(['', '  ', '.', '..', '../a.txt', 'a\\b.txt', 'a\u0000.txt', 'gpj.\u202Eexe', 'x'.repeat(201)])('refuses %j', (name) => {
    expect(() => normalizeItemName(name)).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_NAME' }));
  });
});
