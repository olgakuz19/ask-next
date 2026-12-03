import { startCapture } from "./audio.js";
import { liveUpdate, writeRecap } from "./claude.js";
import { openStream } from "./deepgram.js";

const CHECK_EVERY_MS = 20000;
const MAX_QUESTIONS = 3;
const RESCUE_LINES = [
  "Can you give me an example of that?",
  "Could you explain that the way you would to someone new?",
  "What made you do it that way?",
  "What was the hardest part?",
  "Let me make sure I got that. Can you say the main point again?",
  "What should I be asking that I haven't asked?"
];
const NOISE = /^[\s.,!?]*(\[[^\]]*\]|\([^)]*\)|you|thank you|thanks for watching|bye)?[\s.,!?]*$/i;

const $ = id => document.getElementById(id);
let call = null;
let worker = null;
let modelReady = false;
let modelFailed = false;
let rescueIndex = 0;
const pending = new Map();
let nextSegment = 1;

function banner(message) {
  $("banner").textContent = message;
  $("banner").hidden = !message;
  if (message) $("banner").scrollIntoView({ block: "nearest" });
}

function show(view) {
  for (const id of ["setup", "live", "after"]) $(id).hidden = id !== view;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function fill(list, lines, empty) {
  list.replaceChildren(...(lines.length ? lines : [empty]).map(line => element("li", line)));
}

const usingDeepgram = () => $("speech").value === "deepgram";

function loadSpeechModel() {
  worker?.terminate();
  worker = null;
  for (const segment of pending.values()) segment.done();
  pending.clear();
  modelReady = false;
  modelFailed = false;
  $("deepgramField").hidden = !usingDeepgram();
  $("speechNote").textContent = usingDeepgram()
    ? "The call audio is sent to Deepgram to be turned into text. The text and your notes above go to Claude."
    : "Speech is turned into text on your computer. The text and your notes above go to Claude.";
  if (usingDeepgram()) {
    modelReady = true;
    $("modelStatus").textContent = "Speech goes to Deepgram, no download needed";
    return;
  }
  $("modelStatus").textContent = "Loading the speech model...";
  worker = new Worker("transcribe-worker.js", { type: "module" });
  const failed = message => {
    modelFailed = true;
    $("modelStatus").textContent = "Speech model did not load";
    banner(`The speech model could not load, so nothing can be transcribed. Your network may be blocking the download. Details: ${message}`);
    for (const segment of pending.values()) segment.done();
    pending.clear();
  };
  worker.onerror = event => failed(event.message || "the worker could not start");
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") $("modelStatus").textContent = `Downloading the speech model: ${data.percent}%`;
    if (data.type === "ready") {
      modelReady = true;
      $("modelStatus").textContent = `Speech model ready (${data.device})`;
    }
    if (data.type === "failed") failed(data.message);
    if (data.type === "error") banner(`A piece of speech could not be transcribed: ${data.message}`);
    if (data.type === "text") heard(data.id, data.text);
  };
  worker.postMessage({ type: "load", model: $("speech").value });
}

function transcribe(current, { who, audio, at }) {
  if (modelFailed) return;
  const id = nextSegment++;
  let done;
  const finished = new Promise(resolve => (done = resolve));
  pending.set(id, { current, who, at, done, finished });
  worker.postMessage({ type: "audio", id, audio }, [audio.buffer]);
  updateStatus();
}

function heard(id, text) {
  const segment = pending.get(id);
  if (!segment) return;
  pending.delete(id);
  const { current, who, at } = segment;
  if (text && !NOISE.test(text)) addLine(current, who, text, at);
  segment.done();
  updateStatus();
}

function addLine(current, who, text, at) {
  if (current !== call) return;
  current.lines.push({ who, at, text });
  current.lines.sort((a, b) => a.at - b.at);
  current.fresh = true;
  renderTranscript();
  maybeCheck();
}

function openStreams(current, key) {
  const open = who => openStream(key, {
    onText: (text, at) => addLine(current, who, text, at),
    onCost: amount => {
      if (current === call) addCost(amount);
    },
    onFail: () => {
      if (current === call) banner("Deepgram is not connecting. Check the Deepgram key and credit, or your network may be blocking it. Then end the call and start again.");
    }
  });
  return { them: open("them"), you: open("you") };
}

function updateStatus() {
  if (!call?.capture) return;
  const waiting = [...pending.values()].filter(s => s.current === call);
  const behind = waiting.length ? Math.round((Date.now() - Math.min(...waiting.map(s => s.at))) / 1000) : 0;
  let text = call.thinking ? "Thinking of questions..." : "Listening";
  if (!modelReady) text = "Waiting for the speech model. Sound is being kept.";
  else if (call.streams && !(call.streams.them.connected() && call.streams.you.connected())) text = "Not connected to Deepgram yet.";
  else if (behind > 20) text = `Transcription is ${behind} seconds behind. Try the faster speech model next time.`;
  $("status").textContent = text;
}

function transcriptText() {
  return call.lines.map(l => `${l.who === "you" ? "You" : "Them"}: ${l.text}`).join("\n");
}

function renderTranscript() {
  const box = $("transcript");
  box.replaceChildren(...call.lines.map(l => element("p", `${l.who === "you" ? "You" : "Them"}: ${l.text}`)));
  box.scrollTop = box.scrollHeight;
}

function addCost(amount) {
  call.cost += amount;
  $("costValue").textContent = call.cost < 0.01 ? "under $0.01" : `$${call.cost.toFixed(2)}`;
  $("cost").hidden = false;
}

function explain(error) {
  if (error.status === 401) return "The Claude API key was not accepted. Check it and start a new call.";
  if (error.status === 429) return "Claude is asking us to slow down. It will try again.";
  if (error.status === 400 && /credit balance/i.test(error.message)) return "Your Claude API account is out of credit.";
  return `Claude could not be reached: ${error.message}`;
}

function maybeCheck() {
  if (!call || call.ended || call.blocked || call.thinking || !call.fresh) return;
  if (Date.now() - call.checkedAt < CHECK_EVERY_MS) return;
  if (!call.lines.some(l => l.who === "them")) return;
  check(false);
}

async function check(forced) {
  const current = call;
  if (!current || current.ended) return;
  if (current.thinking) {
    current.forceNext ||= forced;
    return;
  }
  current.thinking = true;
  current.fresh = false;
  current.checkedAt = Date.now();
  $("now").disabled = true;
  updateStatus();
  try {
    const result = await liveUpdate({
      apiKey: current.apiKey,
      model: current.model,
      setup: current.setup,
      transcript: transcriptText() || "(nothing heard yet)",
      shown: current.shown,
      terms: current.terms.map(t => t.term),
      promises: current.promises,
      forced,
      onCost: addCost
    });
    if (current !== call || current.ended) return;
    apply(result);
    banner("");
  } catch (error) {
    if (current !== call || current.ended) return;
    current.blocked = error.status === 401;
    current.fresh = true;
    banner(explain(error));
  } finally {
    current.thinking = false;
    if (current === call) {
      $("now").disabled = false;
      updateStatus();
      if (current.forceNext && !current.blocked) {
        current.forceNext = false;
        check(true);
      }
    }
  }
}

function apply(result) {
  for (const text of result.questions.slice(0, 2)) {
    if (call.shown.includes(text)) continue;
    call.shown.push(text);
    call.questions.unshift({ text, kept: false });
  }
  while (call.questions.length > MAX_QUESTIONS) {
    const oldest = call.questions.findLastIndex(q => !q.kept);
    call.questions.splice(oldest < 0 ? call.questions.length - 1 : oldest, 1);
  }
  for (const item of result.terms) {
    if (!call.terms.some(t => t.term.toLowerCase() === item.term.toLowerCase())) call.terms.unshift(item);
  }
  for (const number of result.answered_goals) {
    const goal = call.goals[number - 1];
    if (goal && !goal.touched) goal.done = true;
  }
  for (const promise of result.new_promises) {
    if (!call.promises.includes(promise)) call.promises.push(promise);
  }
  if (result.summary.length) call.summary = result.summary;
  render();
}

function render() {
  $("questions").replaceChildren(...call.questions.map(question => {
    const item = element("li");
    item.className = question.kept ? "kept" : "";
    const keep = element("button", question.kept ? "Kept" : "Keep");
    keep.onclick = () => {
      question.kept = !question.kept;
      render();
    };
    const done = element("button", "Asked or skip");
    done.onclick = () => {
      call.questions.splice(call.questions.indexOf(question), 1);
      render();
    };
    item.append(element("p", question.text), keep, done);
    return item;
  }));
  if (!call.questions.length) $("questions").append(element("li", "Questions will appear here as the other side talks."));

  $("goalList").replaceChildren(...call.goals.map(goal => {
    const item = element("li");
    item.className = goal.done ? "done" : "";
    const box = element("input");
    box.type = "checkbox";
    box.checked = goal.done;
    box.onchange = () => {
      goal.done = box.checked;
      goal.touched = true;
      render();
    };
    const label = element("label");
    label.append(box, " ", element("span", goal.text));
    item.append(label);
    return item;
  }));
  if (!call.goals.length) $("goalList").append(element("li", "You listed nothing for this call."));

  fill($("terms"), call.terms.map(t => `${t.term}: ${t.meaning}`), "Technical words will be explained here.");
  fill($("promises"), call.promises, "None yet.");
  fill($("summary"), call.summary, "Nothing yet.");
}

function level(who, value) {
  $(`${who}Bar`).style.width = `${Math.min(100, value * 500)}%`;
  updateStatus();
  maybeCheck();
}

async function start() {
  banner("");
  const apiKey = $("apiKey").value.trim();
  if (!apiKey) return banner("Enter your Claude API key first.");
  const deepgramKey = usingDeepgram() ? $("deepgramKey").value.trim() : "";
  if (usingDeepgram() && !deepgramKey) return banner("Enter your Deepgram API key first.");
  if (modelFailed) loadSpeechModel();

  const setup = {
    callType: $("callType").value,
    context: $("context").value.trim(),
    goals: $("goals").value.split("\n").map(g => g.trim()).filter(Boolean)
  };
  const current = {
    apiKey, setup, model: $("model").value,
    lines: [], questions: [], shown: [], terms: [], promises: [], summary: [],
    goals: setup.goals.map(text => ({ text, done: false, touched: false })),
    cost: 0, checkedAt: 0, fresh: false, thinking: false, ended: false, blocked: false, forceNext: false
  };

  $("start").disabled = true;
  try {
    current.capture = await startCapture({
      onSegment: segment => transcribe(current, segment),
      onChunk: deepgramKey ? (who, chunk) => current.streams?.[who].send(chunk) : null,
      onLevel: level,
      onEnded: () => end()
    });
  } catch (error) {
    banner(error.name === "NotAllowedError"
      ? "Sharing or the microphone was not allowed. If you did not click Cancel, a company setting may be blocking it."
      : error.message);
    return;
  } finally {
    $("start").disabled = false;
  }

  call = current;
  const storage = $("remember").checked ? localStorage : sessionStorage;
  for (const [name, value] of [["apiKey", apiKey], ["deepgramKey", $("deepgramKey").value.trim()]]) {
    localStorage.removeItem(name);
    sessionStorage.removeItem(name);
    if (value) storage.setItem(name, value);
  }
  $("cost").hidden = true;
  if (deepgramKey) current.streams = openStreams(current, deepgramKey);
  $("rescueLine").hidden = true;
  $("transcript").replaceChildren();
  show("live");
  render();
  updateStatus();
}

async function end() {
  const current = call;
  if (!current?.capture) return;
  current.capture.stop();
  current.capture = null;
  show("after");
  $("email").value = "";
  $("recap").textContent = "Finishing the transcript...";
  $("retry").hidden = true;
  await Promise.all([...pending.values()].filter(s => s.current === current).map(s => s.finished));
  if (current.streams) await Promise.all([current.streams.them.finish(), current.streams.you.finish()]);
  current.ended = true;
  if (current === call) await recap();
}

async function recap() {
  const current = call;
  $("retry").hidden = true;
  if (!current.lines.length) {
    $("recap").textContent = "Nothing was transcribed, so there is nothing to write up.";
    return;
  }
  $("recap").textContent = "Writing the recap...";
  try {
    const result = await writeRecap({
      apiKey: current.apiKey,
      model: current.model,
      setup: current.setup,
      transcript: transcriptText(),
      promises: current.promises,
      onCost: addCost
    });
    if (current !== call) return;
    const unasked = current.questions.map(q => q.text);
    const section = (title, lines) => `${title}\n${lines.length ? lines.join("\n") : "None"}`;
    $("recap").textContent = [
      section("Main points", result.recap),
      section("Promises", result.promises),
      section("Still open", result.still_open),
      section("Suggested questions left on screen", unasked)
    ].join("\n\n");
    $("email").value = `Subject: ${result.email_subject}\n\n${result.email_body}`;
    banner("");
  } catch (error) {
    if (current !== call) return;
    $("recap").textContent = "The recap could not be written. You can still download the transcript.";
    $("retry").hidden = false;
    banner(explain(error));
  }
}

function download() {
  const text = `${$("recap").textContent}\n\nEmail draft\n${$("email").value}\n\nTranscript\n${transcriptText()}\n`;
  const link = element("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = `call notes ${new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "")}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

$("start").onclick = start;
for (const id of ["apiKey", "deepgramKey"]) {
  $(id).onkeydown = event => {
    if (event.key === "Enter" && !$("start").disabled) start();
  };
}
$("stop").onclick = end;
$("now").onclick = () => check(true);
$("rescue").onclick = () => {
  $("rescueLine").textContent = RESCUE_LINES[rescueIndex++ % RESCUE_LINES.length];
  $("rescueLine").hidden = false;
};
$("retry").onclick = recap;
$("copyEmail").onclick = () => navigator.clipboard.writeText($("email").value)
  .catch(() => banner("Could not copy. Select the text and copy it yourself."));
$("download").onclick = download;
$("again").onclick = () => {
  call = null;
  banner("");
  $("cost").hidden = true;
  show("setup");
};
$("speech").onchange = () => {
  localStorage.setItem("speech", $("speech").value);
  loadSpeechModel();
};
window.addEventListener("beforeunload", event => {
  if (call) event.preventDefault();
});

const savedKey = localStorage.getItem("apiKey");
$("apiKey").value = savedKey || sessionStorage.getItem("apiKey") || "";
$("remember").checked = Boolean(savedKey);
$("deepgramKey").value = localStorage.getItem("deepgramKey") || sessionStorage.getItem("deepgramKey") || "";
const savedSpeech = localStorage.getItem("speech");
if ([...$("speech").options].some(o => o.value === savedSpeech)) $("speech").value = savedSpeech;
loadSpeechModel();
