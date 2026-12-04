// Baixa a mídia recebida (URL pré-assinada vale ~1h, então é na hora) e grava em data/media/wa_<id>.<ext>,
// o mesmo contrato do Baileys: o arquivo é servido em /api/media/<arquivo>.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { safeFetch } from '../../net-guard.mjs';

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

// Extensão só da lista fixa abaixo (derivada do mimeType). A do fileName do remetente nunca vale:
// .html/.svg/.php em /api/media viraria XSS armazenado.
function extensionFor(mimeType) {
  return EXT[String(mimeType || '').split(';')[0].trim().toLowerCase()] || 'bin';
}

/**
 * @param {{id: string, url?: string, base64?: string, mimeType?: string}} media
 * @returns {Promise<{file: string, url: string, path: string, buffer: Buffer, bytes: number, mimeType: string}>}
 *   `url` é o caminho público (/api/media/<arquivo>); `buffer` serve para transcrever sem reler o disco.
 * @throws {MediaTooLargeError} acima de 25 MB (nada é gravado).
 */
export async function downloadMedia(media, { dir = DEFAULT_MEDIA_DIR, safeFetch: guarded = safeFetch, timeoutMs = 30_000, maxBytes = MAX_MEDIA_BYTES } = {}) {
  const rawId = String(media.id || '');
  const safeId = rawId.replace(/[^\w-]/g, '');
  if (!safeId) throw new Error('Mídia sem id de mensagem.');
  let buffer;
  if (media.url) {
    // URL vem do webhook (conteúdo de terceiros): só host público, com redirecionamentos conferidos.
    let res;
    try {
      ({ res } = await guarded(media.url, { maxBytes, timeoutMs }));
    } catch (err) {
      if (/grande demais/i.test(err?.message || '')) throw new MediaTooLargeError(maxBytes + 1);
      throw err;
    }
    if (!res.ok) throw new Error(`Download da mídia falhou: HTTP ${res.status}`);
    buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) throw new MediaTooLargeError(buffer.length);
  } else if (media.base64) {
    buffer = Buffer.from(media.base64.replace(/^data:[^,]*,/, ''), 'base64');
    if (buffer.length > maxBytes) throw new MediaTooLargeError(buffer.length);
  } else {
    throw new Error('Mídia sem URL nem base64.');
  }
  const mimeType = String(media.mimeType || '');
  // O hash do id original evita que ids diferentes ("a/b" e "ab") caiam no mesmo arquivo.
  const hash = crypto.createHash('sha256').update(rawId).digest('hex').slice(0, 8);
  const file = `wa_${safeId}-${hash}.${extensionFor(mimeType)}`;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file);
  fs.writeFileSync(target, buffer);
  return { file, url: `/api/media/${file}`, path: target, buffer, bytes: buffer.length, mimeType };
}
