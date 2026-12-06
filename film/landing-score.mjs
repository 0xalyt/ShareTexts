import { writeFileSync } from 'node:fs';
import { landingDuration, landingEdit } from './landing-cut.mjs';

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
  const { pick, pair, send, accept, receipt, open, montage, landings, brand, loop } = landingEdit;
  chord(.02, 2.70, [65.41, 130.81, 196], .036);
  pluck(.48, 196, .16, -.26, 1.18);
  swish(2.08, 2.85);
  knock(pick, .19, -.37);
  pluck(pick + .024, 329.63, .10, -.25, .24);
  chord(pair - .32, 2.18, [55, 110, 164.81], .037);
  knock(pair, .15, .15);
  pluck(pair + .05, 246.94, .15, .18, .76);
  knock(send, .30, -.48);
  swish(send + .18, 9.29);
  pluck(9.22, 277.18, .16, .40, .46);
  knock(accept, .17, .39);
  pluck(accept + .03, 554.37, .095, .39, .32);
  knock(receipt, .23, .25);
  pluck(receipt, 392, .27, .32, .9);
  pluck(receipt + .13, 523.25, .17, .40, .97);
  swish(open, open + .58);
  chord(open + .20, 2.36, [130.81, 196, 261.63], .055);
  pluck(14.37, 659.26, .105, .05, .75);
  swish(montage - .23, montage + .19);
  landings.forEach((land, i) => {
    if (i > 0) swish(land - .30, land + .08);
    knock(land, .23 + i * .04, -.28 + i * .28);
    pluck(land + .016, [329.63, 440, 659.26][i], .24, -.26 + i * .26, .62);
  });
  chord(brand - .02, 2.16, [65.41, 130.81, 196, 261.63], .065);
  pluck(brand + .14, 523.25, .16, .03, 1.22);
  swish(loop, landingDuration - .13);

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
