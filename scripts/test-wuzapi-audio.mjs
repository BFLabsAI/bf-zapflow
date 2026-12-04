/**
 * Conversão mp3 -> ogg/opus via ffmpeg. Sem ffmpeg no host, a parte de conversão é pulada com aviso.
 *   node scripts/test-wuzapi-audio.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mp3ToOggOpus, isOgg, FfmpegError } from '../server/providers/wuzapi/audio.mjs';

// Sem ffmpeg: erro claro e marcado como "missing".
const err = await mp3ToOggOpus(Buffer.from('x'), { ffmpegPath: '/caminho/que/nao/existe/ffmpeg' }).catch((e) => e);
assert.ok(err instanceof FfmpegError);
assert.equal(err.missing, true);
assert.match(err.message, /ffmpeg não está instalado/);

assert.equal(isOgg(Buffer.from('OggS\x00')), true);
assert.equal(isOgg(Buffer.from('ID3\x03')), false);

const probe = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
if (probe.error || probe.status !== 0 || !/libopus/.test(probe.stdout)) {
  console.warn('⚠️  ffmpeg com libopus ausente neste host: conversão real pulada (o Dockerfile instala).');
} else {
  // gera 1s de tom em mp3 só para o teste
  const gen = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'mp3', 'pipe:1'], { maxBuffer: 10_000_000 });
  assert.equal(gen.status, 0, 'ffmpeg gerou o mp3 de teste');
  const ogg = await mp3ToOggOpus(gen.stdout);
  assert.ok(isOgg(ogg), 'saída começa com OggS');
  assert.ok(ogg.includes(Buffer.from('OpusHead')), 'codec opus');

  // entrada inválida: falha com mensagem, não trava
  const bad = await mp3ToOggOpus(Buffer.from('isto não é áudio')).catch((e) => e);
  assert.ok(bad instanceof FfmpegError);
  assert.equal(bad.missing, false);
}

console.log('✅ Conversão de áudio da WuzAPI ok.');
