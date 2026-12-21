// RMS loudness of the rendered stereo PCM, in 100 ms slices. The last slice
// ends at the timeline boundary even if the live engine continues a loop.
export function waveformLevels(start, chunk, rate, totalFrames) {
  const first = Math.floor(start*10/rate);
  const length = Math.min(chunk.left.length, Math.max(0, totalFrames-start));
  const levels = [];
  // Render requests start on whole seconds, so they do not split a slice.
  for (let i=0; i<length;) {
    const bucket = Math.floor((start+i)*10/rate);
    const end = Math.min(length, Math.ceil((bucket+1)*rate/10)-start);
    let energy = 0;
    for (let j=i; j<end; j++) energy += chunk.left[j]**2 + chunk.right[j]**2;
    levels.push(Math.sqrt(energy/(2*(end-i))));
    i = end;
  }
  return {first, levels:Float32Array.from(levels)};
}
