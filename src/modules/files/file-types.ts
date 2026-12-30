import { extname } from 'node:path';
import { HttpError } from '../../utils/http-error.js';

type Signature = (head: Buffer) => boolean;

const startsWith = (...bytes: number[]): Signature => (head) => bytes.every((byte, index) => head[index] === byte);
const ascii = (text: string, offset = 0): Signature => (head) =>
  head.toString('latin1', offset, offset + text.length) === text;
const isZip = startsWith(0x50, 0x4b, 0x03, 0x04);
const isLegacyOffice = startsWith(0xd0, 0xcf, 0x11, 0xe0);
const isText: Signature = (head) => !head.includes(0);

export type PreviewKind = 'pdf' | 'image' | 'text' | 'docx' | 'xlsx';
interface FileType { mimeType: string; matches: Signature; preview?: PreviewKind }

const openXml = 'application/vnd.openxmlformats-officedocument';

/**
 * Accepted uploads. The stored MIME type comes from this table, never from the browser, and
 * formats a browser could execute (HTML, SVG, scripts) are deliberately missing.
 */
const fileTypes: Record<string, FileType> = {
  '.pdf': { mimeType: 'application/pdf', matches: ascii('%PDF-'), preview: 'pdf' },
  '.png': { mimeType: 'image/png', matches: startsWith(0x89, 0x50, 0x4e, 0x47), preview: 'image' },
  '.jpg': { mimeType: 'image/jpeg', matches: startsWith(0xff, 0xd8, 0xff), preview: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', matches: startsWith(0xff, 0xd8, 0xff), preview: 'image' },
  '.webp': { mimeType: 'image/webp', matches: (head) => ascii('RIFF')(head) && ascii('WEBP', 8)(head), preview: 'image' },
  '.gif': { mimeType: 'image/gif', matches: ascii('GIF8'), preview: 'image' },
  '.txt': { mimeType: 'text/plain', matches: isText, preview: 'text' },
  '.md': { mimeType: 'text/markdown', matches: isText, preview: 'text' },
  '.csv': { mimeType: 'text/csv', matches: isText, preview: 'text' },
  '.docx': { mimeType: `${openXml}.wordprocessingml.document`, matches: isZip, preview: 'docx' },
  '.xlsx': { mimeType: `${openXml}.spreadsheetml.sheet`, matches: isZip, preview: 'xlsx' },
  '.pptx': { mimeType: `${openXml}.presentationml.presentation`, matches: isZip },
  '.doc': { mimeType: 'application/msword', matches: isLegacyOffice },
  '.xls': { mimeType: 'application/vnd.ms-excel', matches: isLegacyOffice },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', matches: isLegacyOffice },
  '.zip': { mimeType: 'application/zip', matches: isZip },
};

export const signatureLength = 4096;
export const fileExtension = (name: string): string => extname(name).toLowerCase();

export function requireSupportedType(name: string): FileType {
  const extension = fileExtension(name);
  const type = Object.hasOwn(fileTypes, extension) ? fileTypes[extension] : undefined;
  if (!type) {
    throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', `This file type is not supported. Allowed: ${Object.keys(fileTypes).join(', ')}.`);
  }
  return type;
}

export function previewKindFor(mimeType: string): PreviewKind | null {
  return Object.values(fileTypes).find((type) => type.mimeType === mimeType)?.preview ?? null;
}

/** Display names are never used as paths, but separators and control characters are still refused. */
export function normalizeItemName(value: string): string {
  const name = value.normalize('NFC').trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 200 || name === '.' || name === '..' || /[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)) {
    throw new HttpError(400, 'INVALID_NAME', 'Use a name of 1 to 200 characters without slashes.');
  }
  return name;
}
