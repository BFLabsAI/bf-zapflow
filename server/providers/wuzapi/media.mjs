// Baixa a mídia recebida (URL pré-assinada vale ~1h, então é na hora) e grava na pasta de mídia da unidade
// como wa_<id>-<hash>.<ext>; o arquivo é servido em /api/media/<arquivo>.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { safeFetch } from '../../net-guard.mjs';
import { safeMediaExt } from '../../midia-recebida.mjs';

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MEDIA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data', 'media');
// Extensões que cada tipo de mídia pode ter. O resto vira .bin (só download, nunca aberto no navegador).
const KIND_EXT = { image: ['jpg', 'png', 'webp'], audio: ['ogg', 'mp3', 'm4a'], document: ['pdf', 'jpg', 'png', 'webp'] };
const TODAS_EXT = [...new Set(Object.values(KIND_EXT).flat())]; // sem o tipo declarado, vale qualquer uma delas

export class MediaTooLargeError extends Error {
  constructor(bytes) {
    super(`Mídia de ${Math.round(bytes / 1048576)} MB passa do limite de ${MAX_MEDIA_BYTES / 1048576} MB.`);
    this.name = 'MediaTooLargeError';
    this.bytes = bytes;
  }
}

/**
 * @param {{id: string, kind?: 'image'|'audio'|'document', url?: string, base64?: string, mimeType?: string}} media
 * @returns {Promise<{file: string, url: string, path: string, buffer: Buffer, bytes: number, mimeType: string, unverified: boolean}>}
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
  // O tipo declarado pelo remetente não vale nada: os primeiros bytes têm que bater, senão vira .bin.
  let ext = safeMediaExt(mimeType, buffer);
  if (!(KIND_EXT[media.kind] || TODAS_EXT).includes(ext)) ext = 'bin';
  const file = `wa_${safeId}-${hash}.${ext}`;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file);
  fs.writeFileSync(target, buffer);
  return { file, url: `/api/media/${file}`, path: target, buffer, bytes: buffer.length, mimeType, unverified: ext === 'bin' };
}
