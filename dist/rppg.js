export const DURATION = 30;
export const REGIONS = [
  { id: "forehead", x: 0.425, y: 0.23, width: 0.15, height: 0.09 },
  { id: "left", x: 0.355, y: 0.51, width: 0.095, height: 0.095 },
  { id: "right", x: 0.55, y: 0.51, width: 0.095, height: 0.095 },
];

const WIDTH = 96;
const HEIGHT = 72;
const SAMPLE_RATE = 25;
const MIN_BPM = 40;
const MAX_BPM = 200;
const SPECTRUM_START = 30;
const SPECTRUM_END = 220;
const brightness = (r, g, b) => 0.213 * r + 0.715 * g + 0.072 * b;
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

export function createSampler() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas unavailable");

  const rectangles = REGIONS.map(({ x, y, width, height }) => ({
    left: Math.round(x * WIDTH),
    right: Math.round((x + width) * WIDTH),
    top: Math.round(y * HEIGHT),
    bottom: Math.round((y + height) * HEIGHT),
  }));
  let lastThumbnail = null;

  return (video, time) => {
    context.drawImage(video, 0, 0, WIDTH, HEIGHT);
    const pixels = context.getImageData(0, 0, WIDTH, HEIGHT).data;
    const regions = rectangles.map(({ left, right, top, bottom }) => {
      const sum = [0, 0, 0];
      let valid = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const offset = (y * WIDTH + x) * 4;
          const r = pixels[offset];
          const g = pixels[offset + 1];
          const b = pixels[offset + 2];
          const light = brightness(r, g, b);
          if (light < 20 || light > 245 || Math.max(r, g, b) > 252) continue;
          sum[0] += r;
          sum[1] += g;
          sum[2] += b;
          valid++;
        }
      }
      if (valid < (right - left) * (bottom - top) * 0.8) return null;
      return sum.map((channel) => channel / valid);
    });

    // Compare a sparse grid over the guided face area, including its edges.
    const thumbnail = [];
    for (let y = 12; y < 62; y += 4) {
      for (let x = 26; x < 71; x += 4) {
        const offset = (y * WIDTH + x) * 4;
        thumbnail.push(brightness(pixels[offset], pixels[offset + 1], pixels[offset + 2]));
      }
    }
    const motion = lastThumbnail
      ? average(thumbnail.map((light, i) => Math.abs(light - lastThumbnail[i])))
      : 0;
    lastThumbnail = thumbnail;
    return { time, regions, motion };
  };
}

function resample(frames, region, count) {
  const channels = [[], [], []];
  let next = 1;
  for (let index = 0; index < count; index++) {
    const time = frames[0].time + index / SAMPLE_RATE;
    while (frames[next].time < time && next < frames.length - 1) next++;
    const a = frames[next - 1];
    const b = frames[next];
    const fraction = (time - a.time) / (b.time - a.time);
    for (let channel = 0; channel < 3; channel++) {
      const start = a.regions[region][channel];
      channels[channel].push(start + fraction * (b.regions[region][channel] - start));
    }
  }
  return channels;
}

function deviation(values, center) {
  return Math.sqrt(average(values.map((value) => (value - center) ** 2)));
}

// POS, following Wang et al. doi:10.1109/TBME.2016.2609282.
function extractPulse(channels) {
  const size = channels[0].length;
  const window = Math.round(SAMPLE_RATE * 1.6);
  const signal = new Float64Array(size);
  const weight = new Float64Array(size);
  for (let start = 0; start <= size - window; start += 2) {
    const [red, green, blue] = channels.map((channel) => channel.slice(start, start + window));
    const means = [average(red), average(green), average(blue)];
    if (means.some((mean) => mean < 8)) continue;
    const x = [];
    const y = [];
    for (let index = 0; index < window; index++) {
      const r = red[index] / means[0];
      const g = green[index] / means[1];
      const b = blue[index] / means[2];
      x.push(g - b);
      y.push(g + b - 2 * r);
    }
    const xMean = average(x);
    const yMean = average(y);
    const yVariation = deviation(y, yMean);
    if (yVariation < 0.00001) continue;
    const scale = deviation(x, xMean) / yVariation;
    for (let index = 0; index < window; index++) {
      const taper = Math.sin(Math.PI * (index + 0.5) / window) ** 2;
      signal[start + index] += taper * (x[index] - xMean + scale * (y[index] - yMean));
      weight[start + index] += taper;
    }
  }
  return Array.from(signal, (value, index) => weight[index] ? value / weight[index] : 0);
}

function peak(signal) {
  const mean = average(signal);
  if (deviation(signal, mean) < 0.00018) return null;
  const tapered = signal.map((value, index) =>
    (value - mean) * Math.sin(Math.PI * index / (signal.length - 1)) ** 2,
  );
  const band = [];
  for (let bpm = SPECTRUM_START; bpm <= SPECTRUM_END; bpm++) {
    const angle = 2 * Math.PI * bpm / (60 * SAMPLE_RATE);
    let real = 0;
    let imaginary = 0;
    for (let index = 0; index < tapered.length; index++) {
      real += tapered[index] * Math.cos(angle * index);
      imaginary += tapered[index] * Math.sin(angle * index);
    }
    band.push(real ** 2 + imaginary ** 2);
  }

  const best = band.indexOf(Math.max(...band));
  const bpm = best + SPECTRUM_START;
  if (bpm < MIN_BPM || bpm > MAX_BPM) return null;
  const neighborhood = Math.ceil(1.7 * 60 * SAMPLE_RATE / tapered.length);
  let peakEnergy = 0;
  let total = 0;
  let rival = 0;
  for (let index = 0; index < band.length; index++) {
    total += band[index];
    if (Math.abs(index - best) <= neighborhood) {
      peakEnergy += band[index];
    } else {
      rival = Math.max(rival, band[index]);
    }
  }
  if (peakEnergy / total < 0.37 || band[best] < rival * 2.2) return null;
  return bpm;
}

export function estimateHeartRate(samples) {
  if (samples.length < 420 || samples.at(-1).time - samples[0].time < DURATION - 1) {
    return { reason: "frames" };
  }
  if (samples.filter((frame) => frame.motion > 4.5).length / samples.length > 0.12) {
    return { reason: "motion" };
  }

  const estimates = [];
  let usableRegions = 0;
  let coveredRegions = 0;
  for (let region = 0; region < REGIONS.length; region++) {
    const frames = samples.filter((frame) => frame.regions[region] && frame.motion <= 4.5);
    if (frames.length < samples.length * 0.88) continue;
    coveredRegions++;
    const duration = frames.at(-1).time - frames[0].time;
    const maxGap = Math.max(...frames.slice(1).map((frame, index) => frame.time - frames[index].time));
    if (duration < DURATION - 1.2 || maxGap > 0.35) continue;
    usableRegions++;

    const signal = extractPulse(resample(frames, region, Math.floor(duration * SAMPLE_RATE) + 1))
      .slice(SAMPLE_RATE, -SAMPLE_RATE);
    const bpm = peak(signal);
    const early = peak(signal.slice(0, Math.ceil(signal.length * 0.58)));
    const late = peak(signal.slice(Math.floor(signal.length * 0.42)));
    if (bpm && early && late && Math.abs(early - bpm) <= 8 && Math.abs(late - bpm) <= 8) {
      estimates.push(bpm);
    }
  }

  if (coveredRegions < 2) return { reason: "light" };
  if (usableRegions < 2) return { reason: "frames" };
  estimates.sort((a, b) => a - b);
  const agreed = estimates
    .map((bpm) => estimates.filter((candidate) => candidate >= bpm && candidate <= bpm + 6))
    .sort((a, b) => b.length - a.length)[0];
  return agreed?.length >= 2 ? { bpm: Math.round(average(agreed)) } : { reason: "signal" };
}

export function demoSamples() {
  return Array.from({ length: DURATION * SAMPLE_RATE }, (_, index) => {
    const time = index / SAMPLE_RATE;
    const pulse = Math.sin(2 * Math.PI * 1.2 * time);
    const light = 1 + 0.025 * Math.sin(2 * Math.PI * 0.31 * time);
    const zones = [[150, 113, 92], [126, 94, 76], [134, 106, 88]];
    const regions = zones.map(([r, g, b], zone) => {
      const noise = 0.07 * Math.sin(index * 2.1 + zone);
      return [r * light + 0.15 * pulse, g * light + 0.80 * pulse + noise, b * light + 0.12 * pulse];
    });
    return { time, regions, motion: 0 };
  });
}
