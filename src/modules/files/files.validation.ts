import { z } from 'zod';

const name = z.string().max(500);
const destination = z.uuid().nullable();
const folderParams = z.object({ folderId: z.uuid() });
const fileParams = z.object({ fileId: z.uuid() });
const hasChange = (value: object) => Object.values(value).some((entry) => entry !== undefined);
const changeRequired = { message: 'Supply a name or a destination.' };

/** Used by the folder listing and by uploads: no folderId means the root. */
export const folderQueryRequest = { query: z.object({ folderId: z.uuid().optional() }).strict() };
export const searchRequest = { query: z.object({ q: z.string().trim().min(1).max(100) }).strict() };

export const createFolderRequest = {
  body: z.object({ name, parentFolderId: destination.default(null) }).strict(),
};
export const updateFolderRequest = {
  params: folderParams,
  body: z.object({ name: name.optional(), parentFolderId: destination.optional() }).strict().refine(hasChange, changeRequired),
};
export const folderIdRequest = { params: folderParams };

export const updateFileRequest = {
  params: fileParams,
  body: z.object({ name: name.optional(), folderId: destination.optional() }).strict().refine(hasChange, changeRequired),
};
export const fileIdRequest = { params: fileParams };
