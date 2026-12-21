import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../js/player.js';

function player(rate, totalFrames) {
  return { audio: { sampleRate: rate }, totalFrames, peaks: new Map(), events: 0, mergePeaks: Player.prototype.mergePeaks,
    emit(name) { assert.equal(name, 'peaks'); this.events++; } };
}
function add(p, start, left, right = left) {
  Player.prototype.addPeaks.call(p, start, {left: Float32Array.from(left), right: Float32Array.from(right)});
}
function near(actual, expected) { assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`); }

test('waveform measures stereo RMS rather than sample peaks', () => {
  const p = player(100, 100);
  const left = Array(100).fill(0), right = Array(100).fill(0);
  left[0] = 1; // A transient must not make the whole bucket full height.
  for (let i=10;i<20;i++) left[i] = 0.5;
  for (let i=20;i<30;i++) { left[i] = 0.5; right[i] = -0.5; }
  for (let i=30;i<40;i++) right[i] = 0.5; // A right-only instrument remains visible.
  add(p, 0, left, right);
  near(p.peaks.get(0), Math.sqrt(1/20));
  near(p.peaks.get(1), Math.sqrt(0.25/2));
  near(p.peaks.get(2), 0.5);
  near(p.peaks.get(3), Math.sqrt(0.25/2));
  assert.equal(p.peaks.get(4), 0);
  assert.equal(p.peaks.size, 10);
  assert.equal(p.events, 1);
});

test('waveform aligns slices at fractional bucket sizes and limits the last chunk', () => {
  const p = player(11025, 11025 + 1103 + 17);
  add(p, 0, Array(11025).fill(1));
  assert.deepEqual([...p.peaks.keys()], [0,1,2,3,4,5,6,7,8,9]);
  add(p, 11025, Array(11025).fill(0.25));
  assert.deepEqual([...p.peaks.keys()], [0,1,2,3,4,5,6,7,8,9,10,11]);
  near(p.peaks.get(10), 0.25);
  near(p.peaks.get(11), 0.25);
  add(p, 22050, [1]); // Later natural loops must not extend the waveform.
  assert.equal(p.peaks.size, 12);
  assert.equal(p.events, 2);
});

test('waveform correctly weights partial final slices and replaces rerendered audio', () => {
  const p = player(100, 14);
  add(p, 0, [1,1,1,1,1,1,1,1,1,1, 1,0,0,0, 1,1]);
  near(p.peaks.get(0), 1);
  near(p.peaks.get(1), 0.5);
  add(p, 0, Array(14).fill(0.125));
  near(p.peaks.get(0), 0.125);
  near(p.peaks.get(1), 0.125);
});
