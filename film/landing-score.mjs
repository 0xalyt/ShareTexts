import { writeFileSync } from 'node:fs';
import { landingDuration, landingEdit, landingTransfers } from './landing-cut.mjs';

const rate = 48000;
const tau = 2 * Math.PI;

export function writeLandingScore(file) {
  const samples = rate * landingDuration;
  const left = new Float32Array(samples);
  const right = new Float32Array(samples);
  let seed = 17411;
  const noise = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
  const layer = (start, length, gain, pan, voice) => {
    for (let j = 0; j < length * rate; j++) {
      const i = Math.round(start * rate) + j;
      if (i >= samples) break;
      const t = j / rate;
      const p = t / length;
      const angle = (1 + (typeof pan === 'function' ? pan(p) : pan)) * Math.PI / 4;
      const value = voice(t, p) * gain * Math.min(1, t / .008, (length - t) / .045);
      left[i] += value * Math.cos(angle);
      right[i] += value * Math.sin(angle);
    }
  };
  const pluck = (start, hz, gain, pan, length = .68) => layer(start, length, gain, pan, (t, p) =>
    Math.exp(-4.7 * p) * Math.sin(tau * hz * t + .52 * Math.sin(tau * hz * 2.005 * t) * Math.exp(-11 * p)));
  const knock = (start, gain, pan) => layer(start, .24, gain, pan, (t, p) =>
    Math.exp(-8 * p) * (.73 * Math.sin(tau * (48 * t + 3.4 * (1 - Math.exp(-40 * t)))) + .27 * noise()));
  const swish = (send, land) => {
    let low = 0, mid = 0;
    layer(send - .09, land - send + .12, .20, p => -.72 + 1.44 * p, (_, p) => {
      const raw = noise();
      low += (.020 + p * .055) * (raw - low);
      mid += (.25 + p * .19) * (raw - mid);
      return (mid - low) * Math.sin(Math.PI * p) ** 1.6 * (.5 + p);
    });
  };
  const chord = (start, length, notes, gain) => notes.forEach((hz, i) => {
    layer(start + i * .045, length - i * .045, gain, (i - 1) * .26, (t, p) =>
      Math.sin(Math.PI * p) ** .8 * (.7 * Math.sin(tau * hz * t) + .3 * Math.sin(tau * (hz + .64) * t)));
  });
  chord(.18, 4.03, [65.41, 130.81, 196], .040);
  chord(3.7, 3.36, [55, 110, 164.81], .038);
  chord(6.75, 3.36, [87.31, 130.81, 174.61], .041);
  chord(9.45, 3.88, [49, 98, 146.83], .041);
  chord(landingEdit.brand - .15, 2.10, [65.41, 130.81, 196, 261.63], .058);
  knock(.05, .19, -.19);
  pluck(.11, 196, .16, -.26, .89);
  for (const { send, land, note } of landingTransfers) {
    pluck(send - .025, note * 2, .16, -.63, .19);
    knock(send, .20, -.40);
    swish(send, land);
    knock(land - .006, .34, .27);
    pluck(land, note, .29, .36);
    pluck(land + .052, note * 1.5, .12, .51, .9);
  }
  pluck(landingEdit.copy, 659.26, .14, .42, .36);
  pluck(landingEdit.playback, 392, .15, .32, .53);
  for (const [i, hz] of [261.63, 392, 523.25, 659.26].entries()) {
    pluck(landingEdit.resolve + landingEdit.receiptOffsets[i], hz, .16, -.38 + i * .24, 1.5);
  }
  swish(landingEdit.loop, 15.94);

  const wav = Buffer.alloc(44 + samples * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 4, 40);
  for (let i = 0; i < samples; i++) {
    wav.writeInt16LE(Math.round(Math.tanh(left[i] * 2.4) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(Math.tanh(right[i] * 2.4) * 32767), 46 + i * 4);
  }
  writeFileSync(file, wav);
}
