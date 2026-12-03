const ADDRESS = "wss://api.deepgram.com/v1/listen?model=nova-3&language=en&encoding=linear16&sample_rate=16000&channels=1&smart_format=true&interim_results=true&endpointing=300&utterance_end_ms=1000";
// Regular list price per stream, so the meter does not read low when a promotion ends
const PRICE_PER_SECOND = 0.0077 / 60;
const MAX_QUEUED = 600;
const MAX_RETRIES = 3;

export function openStream(key, { onText, onCost, onFail }) {
  let socket;
  let queue = [];
  let parts = [];
  let startedAt = 0;
  let retries = 0;
  let retryTimer = 0;
  let closing = false;
  let failed = false;
  let finished = null;
  let resolveFinished = () => {};

  const isOpen = () => socket?.readyState === WebSocket.OPEN;

  function flush() {
    if (parts.length) onText(parts.join(" "), startedAt);
    parts = [];
    startedAt = 0;
  }

  function transmit(audio) {
    socket.send(audio.buffer);
    onCost(audio.length / 16000 * PRICE_PER_SECOND);
  }

  // Deepgram closes a silent connection after 10 seconds
  const keepAlive = setInterval(() => {
    if (isOpen()) socket.send(JSON.stringify({ type: "KeepAlive" }));
  }, 4000);

  function done() {
    clearInterval(keepAlive);
    clearTimeout(retryTimer);
    flush();
    resolveFinished();
  }

  function connect() {
    socket = new WebSocket(ADDRESS, ["token", key]);
    socket.onopen = () => queue.splice(0).forEach(transmit);
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "UtteranceEnd") return flush();
      if (message.type !== "Results") return;
      retries = 0;
      const text = message.channel.alternatives[0].transcript;
      if (text) startedAt ||= Date.now();
      if (text && message.is_final) parts.push(text);
      if (message.speech_final || parts.join(" ").length > 200) flush();
    };
    socket.onclose = () => {
      if (closing) return done();
      if (retries >= MAX_RETRIES) {
        failed = true;
        queue = [];
        done();
        return onFail();
      }
      retries += 1;
      retryTimer = setTimeout(connect, retries * 1000);
    };
  }

  connect();

  return {
    connected: isOpen,
    send(chunk) {
      if (closing || failed) return;
      const audio = Int16Array.from(chunk, v => Math.max(-1, Math.min(1, v)) * 32767);
      if (isOpen()) return transmit(audio);
      queue.push(audio);
      if (queue.length > MAX_QUEUED) queue.shift();
    },
    finish() {
      if (finished) return finished;
      closing = true;
      finished = new Promise(resolve => (resolveFinished = resolve));
      if (failed) {
        resolveFinished();
      } else if (isOpen()) {
        socket.send(JSON.stringify({ type: "CloseStream" }));
        setTimeout(() => {
          socket.close();
          done();
        }, 5000);
      } else {
        socket.close();
        done();
      }
      return finished;
    }
  };
}
