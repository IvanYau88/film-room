import { Resampler } from "./chunker";

const WORKLET_NAME = "film-room-capture";

/** Batches the audio thread's 128-sample blocks so the main thread is not messaged 375 times a second. */
const WORKLET_SOURCE = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.at = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.at++] = ch[i];
        if (this.at === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(2048); this.at = 0; }
      }
    }
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", Capture);
`;

export interface PcmCapture {
  stop(): void;
}

/** Reads the microphone as 16 kHz mono PCM, in order, in blocks of about 40 ms. */
export async function startPcmCapture(stream: MediaStream, onPcm: (samples: Float32Array) => void): Promise<PcmCapture> {
  const context = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } catch (e) {
    void context.close();
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
  if (context.state === "suspended") await context.resume();

  const resampler = new Resampler(context.sampleRate);
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
  node.port.onmessage = (e: MessageEvent<Float32Array>) => onPcm(resampler.push(e.data));
  // A worklet is only pulled by the audio graph while it feeds the destination; mute it so nothing is played back.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(node).connect(mute).connect(context.destination);

  return {
    stop() {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      void context.close();
    },
  };
}
