const RATE = 16000;
const SILENCE_BLOCKS = 7;
const MAX_BLOCKS = 100;
const MIN_VOICED_BLOCKS = 4;
const LEAD_BLOCKS = 3;

const loudness = block => Math.sqrt(block.reduce((sum, v) => sum + v * v, 0) / block.length);

function segmenter(threshold, onSegment) {
  let lead = [];
  let blocks = [];
  let voiced = 0;
  let quiet = 0;
  let startedAt = 0;

  function flush() {
    if (voiced >= MIN_VOICED_BLOCKS) {
      const audio = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
      let offset = 0;
      for (const block of blocks) {
        audio.set(block, offset);
        offset += block.length;
      }
      onSegment(audio, startedAt);
    }
    blocks = [];
    voiced = 0;
    quiet = 0;
  }

  function push(block) {
    const level = loudness(block);
    const speaking = level > threshold;
    if (!blocks.length) {
      if (!speaking) {
        lead.push(block);
        if (lead.length > LEAD_BLOCKS) lead.shift();
        return level;
      }
      blocks = lead;
      lead = [];
      startedAt = Date.now();
    }
    blocks.push(block);
    voiced += speaking ? 1 : 0;
    quiet = speaking ? 0 : quiet + 1;
    if (quiet >= SILENCE_BLOCKS || blocks.length >= MAX_BLOCKS) flush();
    return level;
  }

  return { push, flush };
}

export async function startCapture({ onSegment, onChunk, onLevel, onEnded }) {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("This browser cannot share sound. Use Chrome or Edge on a computer.");
  }
  const streams = [];
  const stopStreams = () => streams.forEach(s => s.getTracks().forEach(t => t.stop()));
  let context;
  try {
    const shared = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: "include"
    });
    streams.push(shared);
    if (!shared.getAudioTracks().length) {
      throw new Error("No sound was shared. Start again and turn on the share audio switch. Sharing a single window never includes sound.");
    }
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    streams.push(mic);

    context = new AudioContext({ sampleRate: RATE });
    await context.audioWorklet.addModule("capture-worklet.js");
    await context.resume();

    const parts = [["them", shared, 0.006], ["you", mic, 0.012]].map(([who, stream, threshold]) => {
      const cutter = segmenter(threshold, (audio, at) => onSegment({ who, audio, at }));
      const node = new AudioWorkletNode(context, "capture", { numberOfOutputs: 0 });
      node.port.onmessage = ({ data }) => {
        if (!onChunk) return onLevel(who, cutter.push(data));
        onChunk(who, data);
        onLevel(who, loudness(data));
      };
      context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node);
      return cutter;
    });

    shared.getTracks().forEach(t => t.addEventListener("ended", onEnded));

    return {
      stop() {
        parts.forEach(p => p.flush());
        stopStreams();
        context.close();
      }
    };
  } catch (error) {
    stopStreams();
    context?.close();
    throw error;
  }
}
