import crypto from 'node:crypto';
import { Files } from 'files-sdk';
import { neon } from 'files-sdk/neon';

export const UPLOADS_BUCKET = 'uploads';
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (safe under Vercel's 4.5 MB request limit)

export type UploadKind = 'part_photo' | 'grv_invoice';

interface AllowedFileSpec {
  mime: string;
  ext: string;
  matchesMagic: (buf: Buffer) => boolean;
}

const IMAGE_SPECS: AllowedFileSpec[] = [
  {
    mime: 'image/jpeg',
    ext: 'jpg',
    matchesMagic: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/png',
    ext: 'png',
    matchesMagic: (b) =>
      b.length >= 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a,
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    matchesMagic: (b) =>
      b.length >= 12 &&
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
];

const PDF_SPEC: AllowedFileSpec = {
  mime: 'application/pdf',
  ext: 'pdf',
  matchesMagic: (b) => b.length >= 4 && b.subarray(0, 4).toString('ascii') === '%PDF',
};

const ALLOWED_BY_KIND: Record<UploadKind, AllowedFileSpec[]> = {
  part_photo: IMAGE_SPECS,
  grv_invoice: [...IMAGE_SPECS, PDF_SPEC],
};

export function isStorageEnabled(): boolean {
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY &&
      process.env.AWS_ENDPOINT_URL_S3
  );
}

let cachedFiles: Files | null = null;
let cachedEndpoint = '';

function getFilesClient(): Files {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3 || '';
  if (!isStorageEnabled()) {
    throw new Error(
      'Neon Object Storage is not configured. Run `neon deploy` (or `neon env pull`) to populate AWS_* bucket credentials.'
    );
  }
  if (!cachedFiles || cachedEndpoint !== endpoint) {
    cachedFiles = new Files({
      adapter: neon({
        bucket: UPLOADS_BUCKET,
        defaultUrlExpiresIn: 3600,
      }),
    });
    cachedEndpoint = endpoint;
  }
  return cachedFiles;
}

export function validateUploadedFile(
  kind: UploadKind,
  buffer: Buffer,
  declaredMime?: string
): { contentType: string; extension: string } {
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds the 4 MB upload limit.');
  }

  const specs = ALLOWED_BY_KIND[kind];
  const matched = specs.find((spec) => spec.matchesMagic(buffer));
  if (!matched) {
    const allowedLabel = kind === 'part_photo' ? 'JPEG, PNG, or WebP images' : 'PDF, JPEG, PNG, or WebP files';
    throw new Error(`Unsupported file format. Only ${allowedLabel} are allowed.`);
  }

  // If caller provided a MIME type that blatantly contradicts the detected file signature, reject
  if (declaredMime) {
    const normalized = declaredMime.toLowerCase().split(';')[0].trim();
    const mimeAliases: Record<string, string[]> = {
      'image/jpeg': ['image/jpeg', 'image/jpg', 'application/octet-stream'],
      'image/png': ['image/png', 'application/octet-stream'],
      'image/webp': ['image/webp', 'application/octet-stream'],
      'application/pdf': ['application/pdf', 'application/octet-stream'],
    };
    const validMimes = mimeAliases[matched.mime] || [matched.mime];
    if (normalized && !validMimes.includes(normalized)) {
      throw new Error('File content does not match the declared file type.');
    }
  }

  return { contentType: matched.mime, extension: matched.ext };
}

export function buildStorageKey(kind: UploadKind, entityId: number, extension: string): string {
  const prefix = kind === 'part_photo' ? 'parts' : 'grvs';
  const uniqueId = crypto.randomUUID();
  return `${prefix}/${entityId}/${uniqueId}.${extension}`;
}

export async function uploadObject(key: string, buffer: Buffer, contentType: string): Promise<void> {
  const files = getFilesClient();
  await files.upload(key, buffer, { contentType });
}

export async function getPresignedReadUrl(
  key: string | null | undefined,
  expiresIn = 3600
): Promise<string | null> {
  if (!key || !isStorageEnabled()) return null;
  try {
    const files = getFilesClient();
    return await files.url(key, { expiresIn });
  } catch (err) {
    console.warn('Failed to presign object URL:', key, err);
    return null;
  }
}

export async function deleteObjectBestEffort(key: string | null | undefined): Promise<void> {
  if (!key || !isStorageEnabled()) return;
  try {
    const files = getFilesClient();
    await files.delete(key);
  } catch (err) {
    console.warn('Failed to delete object from Neon storage:', key, err);
  }
}
