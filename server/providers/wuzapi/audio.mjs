// O TTS (msedge-tts) entrega mp3, mas nota de voz no WhatsApp tem que ser ogg/opus.
import { spawn } from 'node:child_process';

export class FfmpegError extends Error {
  constructor(message, { missing = false } = {}) {
    super(message);
    this.name = 'FfmpegError';
    this.missing = missing;
  }
}

/** Ogg começa com "OggS": já está pronto, não reconverte. */
export const isOgg = (buf) => buf.length > 4 && buf.subarray(0, 4).toString('latin1') === 'OggS';

/** mp3 (Buffer) -> ogg/opus mono (Buffer), via ffmpeg com stdin/stdout. */
export function mp3ToOggOpus(input, { ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg', timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1', '-application', 'voip', '-f', 'ogg', 'pipe:1'];
    const child = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(reject, new FfmpegError(`ffmpeg passou de ${Math.round(timeoutMs / 1000)}s convertendo o áudio.`));
    }, timeoutMs);
    function done(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    }

    child.on('error', (e) =>
      done(reject, e.code === 'ENOENT' ? new FfmpegError('ffmpeg não está instalado no servidor (necessário para enviar áudio).', { missing: true }) : new FfmpegError(`Falha ao iniciar o ffmpeg: ${e.message}`))
    );
    child.stdin.on('error', () => {}); // EPIPE se o ffmpeg sair antes de ler tudo: o 'close' reporta o erro real
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => {
      if (err.length < 2000) err += c;
    });
    child.on('close', (code) => {
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length) done(resolve, buf);
      else done(reject, new FfmpegError(`ffmpeg falhou (código ${code}): ${err.trim().split('\n').pop() || 'sem detalhe'}`));
    });
    child.stdin.end(input);
  });
}
