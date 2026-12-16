/* One headless Web Audio fake shared by the frame harness and the audio audit.
   Two copies drifted before: the audit could pass while the shipping harness
   saw different nodes. There is now one source of truth for node lifetime,
   connections and gain history. */
export class FakeParam {
  value = 0;
  readonly values: number[] = [];
  setTargetAtTime(v: number): void { this.value = v; this.values.push(v); }
  setValueAtTime(v: number): void { this.value = v; this.values.push(v); }
  exponentialRampToValueAtTime(v: number): void { this.value = v; }
  cancelScheduledValues(): void { /* no automation queue in the fake */ }
}

export class FakeAudioNode {
  readonly gain = new FakeParam();
  readonly frequency = new FakeParam();
  readonly Q = new FakeParam();
  readonly pan = new FakeParam();
  readonly playbackRate = new FakeParam();
  readonly nodes: FakeAudioNode[] = [];
  /** Reverse edges, so a test can follow a cue back to its voice gain. */
  readonly inputs: FakeAudioNode[] = [];
  type = '';
  buffer: unknown = null;
  loop = false;
  started = false;
  stopped = false;
  disconnected = false;
  onended: (() => void) | null = null;
  constructor(readonly kind: string) {
    // AudioBufferSourceNode.playbackRate defaults to 1 in a real browser.
    if (kind === 'source') this.playbackRate.value = 1;
  }
  connect(node?: FakeAudioNode): FakeAudioNode {
    if (node) {
      this.nodes.push(node);
      if (node.inputs) node.inputs.push(this);
    }
    return node ?? this;
  }
  disconnect(): void { this.disconnected = true; }
  start(): void { this.started = true; }
  stop(): void { this.stopped = true; }
}

export class FakeAudioContext {
  readonly destination = new FakeAudioNode('destination');
  readonly nodes: FakeAudioNode[] = [];
  readonly sampleRate = 48000;
  currentTime = 0;
  state = 'running';
  created = 0;
  private node(kind: string): FakeAudioNode {
    this.created++;
    const n = new FakeAudioNode(kind);
    this.nodes.push(n);
    return n;
  }
  createGain(): FakeAudioNode { return this.node('gain'); }
  createBufferSource(): FakeAudioNode { return this.node('source'); }
  createBiquadFilter(): FakeAudioNode { return this.node('filter'); }
  createOscillator(): FakeAudioNode { return this.node('osc'); }
  createStereoPanner(): FakeAudioNode { return this.node('panner'); }
  createBuffer(_channels: number, length: number, sampleRate = this.sampleRate): FakeBuffer {
    const data = new Float32Array(length);
    return { length, sampleRate, getChannelData: () => data };
  }
  resume(): Promise<void> { return Promise.resolve(); }
}

/** The steady or peak gain of one node. */
export function peakGain(node: FakeAudioNode): number {
  return Math.max(0, node.gain.value, ...node.gain.values);
}

/** One octave-band power answer for a source or a voice. */
export interface SpectrumBand {
  hz: number;
  power: number;
}

export interface FakeBuffer {
  readonly length: number;
  readonly sampleRate: number;
  getChannelData(_channel?: number): Float32Array;
}

export const OCTAVE_BANDS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000];

const RENDER_RATE = 48000;
const RENDER_SAMPLES = 2048;

function addSignal(a: Float32Array, b: Float32Array): void {
  for (let i = 0; i < a.length; i++) a[i] += b[i];
}

function oscillatorSignal(node: FakeAudioNode): Float32Array {
  const out = new Float32Array(RENDER_SAMPLES);
  const hz = node.frequency.values[0] ?? node.frequency.value;
  if (!(hz > 0)) return out;
  const type = node.type as OscillatorType | '';
  const phaseStep = (2 * Math.PI * hz) / RENDER_RATE;
  for (let i = 0; i < RENDER_SAMPLES; i++) {
    const p = (phaseStep * i) % (2 * Math.PI);
    if (type === 'sine') out[i] = Math.sin(p);
    else if (type === 'sawtooth') out[i] = 2 * (p / (2 * Math.PI)) - 1;
    else if (type === 'square') out[i] = p < Math.PI ? 1 : -1;
    else if (type === 'triangle') out[i] = 1 - 4 * Math.abs(Math.round(p / (2 * Math.PI)) - p / (2 * Math.PI));
  }
  return out;
}

function sourceSignal(node: FakeAudioNode): Float32Array {
  const out = new Float32Array(RENDER_SAMPLES);
  if (node.kind === 'osc') return oscillatorSignal(node);
  if (node.kind !== 'source') return out;
  const buffer = node.buffer as FakeBuffer | null;
  if (!buffer || typeof buffer.getChannelData !== 'function') return out;
  const data = buffer.getChannelData(0);
  if (!data.length) return out;
  const rate = node.playbackRate.value > 0 ? node.playbackRate.value : 1;
  for (let i = 0; i < RENDER_SAMPLES; i++) {
    out[i] = data[Math.floor(i * rate) % data.length] ?? 0;
  }
  return out;
}

function biquadSignal(node: FakeAudioNode, input: Float32Array): Float32Array {
  const fc = Math.max(10, node.frequency.value);
  const q = Math.max(0.1, node.Q.value);
  const w0 = (2 * Math.PI * fc) / RENDER_RATE;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (node.type === 'lowpass') {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (node.type === 'highpass') {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (node.type === 'bandpass') {
    b0 = alpha; b1 = 0; b2 = -alpha;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else {
    return input.slice();
  }
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const y = (b0 / a0) * input[i] + (b1 / a0) * x1 + (b2 / a0) * x2
      - (a1 / a0) * y1 - (a2 / a0) * y2;
    out[i] = y;
    x2 = x1; x1 = input[i]; y2 = y1; y1 = y;
  }
  return out;
}

function applyTransfer(node: FakeAudioNode, input: Float32Array, peak: boolean): Float32Array {
  if (node.kind === 'gain') {
    const level = peak ? peakGain(node) : node.gain.value;
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = input[i] * level;
    return out;
  }
  if (node.kind === 'filter') return biquadSignal(node, input);
  return input.slice();
}

function upstreamSignal(node: FakeAudioNode, peak: boolean, seen: Set<FakeAudioNode>): Float32Array {
  if (seen.has(node)) return new Float32Array(RENDER_SAMPLES);
  seen.add(node);
  if (node.kind === 'source' || node.kind === 'osc') return sourceSignal(node);
  const sum = new Float32Array(RENDER_SAMPLES);
  for (const input of Array.isArray(node.inputs) ? node.inputs : []) {
    addSignal(sum, upstreamSignal(input, peak, new Set(seen)));
  }
  return applyTransfer(node, sum, peak);
}

function downstreamSignal(
  node: FakeAudioNode, input: Float32Array, peak: boolean, seen: Set<FakeAudioNode>
): Float32Array {
  if (node.kind === 'destination' || seen.has(node)) return input.slice();
  seen.add(node);
  const out = new Float32Array(input.length);
  for (const next of Array.isArray(node.nodes) ? node.nodes : []) {
    const transformed = applyTransfer(next, input, peak);
    addSignal(out, downstreamSignal(next, transformed, peak, new Set(seen)));
  }
  return out;
}

function bandPower(signal: Float32Array, hz: number): number {
  let re = 0;
  let im = 0;
  let weight = 0;
  for (let i = 0; i < signal.length; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (signal.length - 1));
    const a = (2 * Math.PI * hz * i) / RENDER_RATE;
    const v = signal[i] * w;
    re += v * Math.cos(a);
    im -= v * Math.sin(a);
    weight += w;
  }
  return weight > 0 ? (2 * (re * re + im * im)) / (weight * weight) : 0;
}

function spectrumOf(start: FakeAudioNode, peak: boolean): SpectrumBand[] {
  const signal = downstreamSignal(
    start, upstreamSignal(start, peak, new Set()), peak, new Set()
  );
  return OCTAVE_BANDS.map((hz) => ({ hz, power: bandPower(signal, hz) }));
}

/** A voice's octave-band power at the panner, including its bus and master. */
export function cueSpectrum(panner: FakeAudioNode): SpectrumBand[] {
  return spectrumOf(panner, true);
}

/** A running source's octave-band power at the destination. */
export function sourceSpectrum(source: FakeAudioNode): SpectrumBand[] {
  return spectrumOf(source, false);
}

export function isBedSource(node: FakeAudioNode): boolean {
  return (node.kind === 'source' && node.loop && node.started && !node.stopped) ||
    (node.kind === 'osc' && node.frequency.value === 46 && node.started && !node.stopped);
}

/** Follow one path to the destination and multiply every gain on it. */
export function pathGain(start: FakeAudioNode): number {
  let node: FakeAudioNode | undefined = start;
  let gain = 1;
  const seen = new Set<FakeAudioNode>();
  while (node && !seen.has(node)) {
    seen.add(node);
    if (node.kind === 'gain') gain *= node.gain.value;
    if (node.kind === 'destination') break;
    node = node.nodes[0];
  }
  return gain;
}

/** A voice's local gain, read from the gain node feeding its panner. */
export function voiceGain(panner: FakeAudioNode): number {
  const gain = panner.inputs.find((n) => n.kind === 'gain');
  return gain ? peakGain(gain) : 0;
}

/** Follow a node's outgoing connections to the bus gain that feeds the master. */
export function downstreamGain(start: FakeAudioNode): number {
  const seen = new Set<FakeAudioNode>();
  const walk = (node: FakeAudioNode, depth: number): number => {
    if (depth > 6 || seen.has(node)) return 0;
    seen.add(node);
    if (node.kind === 'destination') return 0;
    if (node.kind === 'gain' && node.gain.value > 0.01) return node.gain.value;
    for (const next of node.nodes) {
      const found = walk(next, depth + 1);
      if (found > 0) return found;
    }
    return 0;
  };
  for (const next of start.nodes) {
    const found = walk(next, 0);
    if (found > 0) return found;
  }
  return 0;
}
