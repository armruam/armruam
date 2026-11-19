import { createReadStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { fileTypeFromBuffer } from 'file-type';
import { randomToken, sha256 } from './crypto.js';
import { badRequest } from './errors.js';

/** Allowed upload types: detected from magic bytes, NOT from client-supplied mime/extension. */
export const ALLOWED_TYPES: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'video/mp4': ['mp4'],
  'video/quicktime': ['mov'],
};

export interface StoredFile {
  storedName: string;
  mime: string;
  size: number;
  sha256: string;
}

export interface FileStorage {
  put(buf: Buffer, ext: string): Promise<string>;
  get(storedName: string): Promise<Readable>;
  remove(storedName: string): Promise<void>;
  healthy(): Promise<boolean>;
}

export class LocalFileStorage implements FileStorage {
  constructor(private dir: string) {}
  private resolve(name: string) {
    if (!/^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(name)) throw badRequest('invalid file name');
    return path.join(this.dir, name.slice(0, 2), name);
  }
  async put(buf: Buffer, ext: string): Promise<string> {
    const name = `${randomToken(24)}.${ext}`;
    const full = this.resolve(name);
    await mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
    await writeFile(full, buf, { mode: 0o640, flag: 'wx' });
    return name;
  }
  async get(storedName: string): Promise<Readable> {
    const full = this.resolve(storedName);
    await stat(full);
    return createReadStream(full);
  }
  async remove(storedName: string): Promise<void> {
    await unlink(this.resolve(storedName)).catch(() => undefined);
  }
  async healthy(): Promise<boolean> {
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o750 });
      const probe = path.join(this.dir, '.health');
      await writeFile(probe, String(Date.now()));
      await unlink(probe);
      return true;
    } catch {
      return false;
    }
  }
}

export async function validateUpload(buf: Buffer, originalName: string, maxBytes: number): Promise<{ mime: string; ext: string; sha: string }> {
  if (buf.length === 0) throw badRequest('ไฟล์ว่างเปล่า');
  if (buf.length > maxBytes) throw badRequest(`ไฟล์ใหญ่เกิน ${Math.round(maxBytes / 1024 / 1024)} MB`);
  const detected = await fileTypeFromBuffer(buf);
  if (!detected || !ALLOWED_TYPES[detected.mime]) {
    throw badRequest('ชนิดไฟล์ไม่อนุญาต (รองรับ JPG, PNG, WEBP, PDF, MP4, MOV)');
  }
  const ext = (originalName.split('.').pop() ?? '').toLowerCase();
  if (!ALLOWED_TYPES[detected.mime].includes(ext)) {
    throw badRequest('นามสกุลไฟล์ไม่ตรงกับเนื้อหาไฟล์');
  }
  return { mime: detected.mime, ext: ALLOWED_TYPES[detected.mime][0], sha: sha256(buf) };
}

export function safeDisplayName(name: string): string {
  // strip path components & control chars, keep Thai/latin
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f"<>]/g, '').slice(0, 200) || 'file';
}
