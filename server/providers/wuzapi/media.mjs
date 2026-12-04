// Baixa a mídia recebida (URL pré-assinada vale ~1h, então é na hora) e grava em data/media/wa_<id>.<ext>,
// o mesmo contrato do Baileys: o arquivo é servido em /api/media/<arquivo>.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MEDIA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data', 'media');
const EXT = {
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'application/pdf': 'pdf',
};

export class MediaTooLargeError extends Error {
  constructor(bytes) {
    super(`Mídia de ${Math.round(bytes / 1048576)} MB passa do limite de ${MAX_MEDIA_BYTES / 1048576} MB.`);
    this.name = 'MediaTooLargeError';
    this.bytes = bytes;
  }
}

function extensionFor(mimeType, fileName) {
  const byMime = EXT[String(mimeType || '').split(';')[0].trim().toLowerCase()];
  if (byMime) return byMime;
  const fromName = path.extname(String(fileName || '')).slice(1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(fromName) ? fromName : 'bin';
}

/**
 * @param {{id: string, url?: string, base64?: string, mimeType?: string, fileName?: string}} media
 * @returns {Promise<{file: string, url: string, path: string, buffer: Buffer, bytes: number, mimeType: string}>}
 *   `url` é o caminho público (/api/media/<arquivo>); `buffer` serve para transcrever sem reler o disco.
 * @throws {MediaTooLargeError} acima de 25 MB (nada é gravado).
 */
export async function downloadMedia(media, { dir = DEFAULT_MEDIA_DIR, fetch: fetchImpl = globalThis.fetch, timeoutMs = 30_000, maxBytes = MAX_MEDIA_BYTES } = {}) {
  const safeId = String(media.id || '').replace(/[^\w-]/g, '');
  if (!safeId) throw new Error('Mídia sem id de mensagem.');
  let buffer;
  if (media.url) {
    if (!/^https?:\/\//i.test(media.url)) throw new Error('URL de mídia inválida.');
    const res = await fetchImpl(media.url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Download da mídia falhou: HTTP ${res.status}`);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > maxBytes) throw new MediaTooLargeError(declared);
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new MediaTooLargeError(total);
      chunks.push(chunk);
    }
    buffer = Buffer.concat(chunks);
  } else if (media.base64) {
    buffer = Buffer.from(media.base64.replace(/^data:[^,]*,/, ''), 'base64');
    if (buffer.length > maxBytes) throw new MediaTooLargeError(buffer.length);
  } else {
    throw new Error('Mídia sem URL nem base64.');
  }
  const mimeType = String(media.mimeType || '');
  const file = `wa_${safeId}.${extensionFor(mimeType, media.fileName)}`;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file);
  fs.writeFileSync(target, buffer);
  return { file, url: `/api/media/${file}`, path: target, buffer, bytes: buffer.length, mimeType };
}
