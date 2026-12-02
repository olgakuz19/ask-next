import { pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

let recognizer = null;
let queue = Promise.resolve();

async function load(model) {
  const progress_callback = p => {
    if (p.status === "progress" && p.file?.endsWith(".onnx")) {
      postMessage({ type: "progress", percent: Math.round(p.progress) });
    }
  };
  const gpu = Boolean(await navigator.gpu?.requestAdapter().catch(() => null));
  if (gpu) {
    try {
      recognizer = await pipeline("automatic-speech-recognition", model, {
        device: "webgpu",
        dtype: { encoder_model: "fp32", decoder_model_merged: "q4" },
        progress_callback
      });
      await recognizer(new Float32Array(16000));
      postMessage({ type: "ready", device: "graphics chip" });
      return;
    } catch (error) {
      console.warn("WebGPU failed, using the processor", error);
    }
  }
  recognizer = await pipeline("automatic-speech-recognition", model, { device: "wasm", dtype: "q8", progress_callback });
  postMessage({ type: "ready", device: "processor" });
}

onmessage = ({ data }) => {
  queue = queue.then(async () => {
    if (data.type === "load") {
      await load(data.model);
      return;
    }
    let text = "";
    try {
      if (recognizer) text = (await recognizer(data.audio)).text.trim();
    } catch (error) {
      postMessage({ type: "error", message: String(error.message || error) });
    }
    postMessage({ type: "text", id: data.id, text });
  }).catch(error => postMessage({ type: "failed", message: String(error.message || error) }));
};
