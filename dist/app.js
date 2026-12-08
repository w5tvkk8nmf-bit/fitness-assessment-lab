import { createSampler, demoSamples, DURATION, estimateHeartRate, REGIONS } from "./rppg.js?v=1";

const byId = (id) => document.getElementById(id);
const tests = {
  chair: {
    name: "30 秒坐站", unit: "次", label: "完成次數（次）", placeholder: "輸入完成次數", step: "1",
    guide: "使用穩固且靠牆的椅子。從坐姿站直後再坐回，記錄 30 秒內完成的次數。",
  },
  balance: {
    name: "單腳站立", unit: "秒", label: "站立時間（秒）", placeholder: "輸入秒數或使用計時器", step: "0.1",
    guide: "在平坦地面、可扶靠的位置睜眼單腳站立。另一腳觸地或需要扶靠時停止計時。",
  },
  jump: {
    name: "垂直跳", unit: "公分", label: "跳躍高度（公分）", placeholder: "輸入高度差", step: "0.1",
    guide: "在防滑、空曠處測量垂直跳。用跳躍時的最高觸及點減去站立時的觸及點。",
  },
  heart: { name: "心率估算", unit: "次／分鐘" },
};
const contexts = { rest: "靜息", after: "運動後", left: "左腳", right: "右腳" };
const storageKey = "fitness-assessment-lab:records:v1";
const dateFormat = new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short", hour12: false });

function setMessage(id, message, error = false) {
  const element = byId(id);
  if (element.textContent !== message) element.textContent = message;
  element.dataset.error = String(error);
}

function readRecords() {
  const value = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(value)) return [];
  return value.filter((record) =>
    record && Object.hasOwn(tests, record.type) &&
    typeof record.id === "string" && Number.isFinite(record.value) && Number.isFinite(record.time),
  ).sort((a, b) => b.time - a.time);
}

let records = [];
function loadRecords() {
  try {
    records = readRecords();
    renderRecords();
  } catch {
    renderRecords();
    setMessage("record-message", "無法讀取這個瀏覽器的本機紀錄。", true);
  }
}

function updateRecords(change) {
  try {
    const next = change(readRecords());
    localStorage.setItem(storageKey, JSON.stringify(next));
    records = next;
    renderRecords();
    return true;
  } catch {
    return false;
  }
}

function recordValue(type, value, context = "") {
  const record = { id: crypto.randomUUID(), time: Date.now(), type, value, context };
  return updateRecords((previous) => [record, ...previous]);
}

function describeValue(record) {
  return `${record.value} ${tests[record.type].unit}`;
}

function renderRecords() {
  for (const type of Object.keys(tests)) {
    const latest = records.find((record) => record.type === type);
    byId(`metric-${type}`).textContent = latest?.value ?? "—";
    const context = latest && Object.hasOwn(contexts, latest.context) ? contexts[latest.context] : "";
    if (type === "heart" || type === "balance") {
      byId(`meta-${type}`).textContent = context ? `${tests[type].unit} · ${context}` : tests[type].unit;
    }
  }

  byId("record-count").textContent = `（${records.length} 筆）`;
  byId("export").disabled = records.length === 0;
  const rows = records.map((record) => {
    const row = document.createElement("tr");
    const context = Object.hasOwn(contexts, record.context) ? contexts[record.context] : "—";
    const values = [dateFormat.format(record.time), tests[record.type].name, describeValue(record), context];
    for (const value of values) row.insertCell().textContent = value;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "刪除";
    remove.setAttribute("aria-label", `刪除 ${values[0]} 的${values[1]}紀錄`);
    remove.addEventListener("click", () => {
      const adjacent = row.nextElementSibling ?? row.previousElementSibling;
      const adjacentId = adjacent?.dataset.id;
      if (updateRecords((previous) => previous.filter(({ id }) => id !== record.id))) {
        setMessage("record-message", "已刪除這筆紀錄。");
        const nextButton = [...byId("record-rows").rows]
          .find((candidate) => candidate.dataset.id === adjacentId)?.querySelector("button");
        (nextButton ?? byId("record-rows").closest(".table-wrap")).focus();
      } else {
        setMessage("record-message", "無法更新本機紀錄。", true);
      }
    });
    row.dataset.id = record.id;
    row.insertCell().append(remove);
    return row;
  });

  if (!rows.length) {
    const row = document.createElement("tr");
    const empty = row.insertCell();
    empty.colSpan = 5;
    empty.className = "empty-row";
    empty.textContent = "尚無紀錄。儲存心率或測驗成績後會顯示在這裡。";
    rows.push(row);
  }
  byId("record-rows").replaceChildren(...rows);
}

byId("export").addEventListener("click", () => {
  const csvRows = [["時間", "評估項目", "結果", "單位", "情境"], ...records.map((record) => [
    new Date(record.time).toISOString(), tests[record.type].name, record.value, tests[record.type].unit,
    Object.hasOwn(contexts, record.context) ? contexts[record.context] : "",
  ])];
  const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
  const url = URL.createObjectURL(new Blob(
    ["\uFEFF", csvRows.map((row) => row.map(quote).join(",")).join("\r\n") + "\r\n"],
    { type: "text/csv;charset=utf-8" },
  ));
  const link = document.createElement("a");
  link.href = url;
  link.download = "fitness-assessments.csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
});
window.addEventListener("storage", (event) => {
  if (event.key === storageKey || event.key === null) loadRecords();
});

const fitnessType = byId("fitness-type");
const fitnessValue = byId("fitness-value");
const timerDigits = byId("timer-value").firstChild;
const timer = { started: null, elapsed: 0, request: null };

function currentElapsed() {
  return timer.elapsed + (timer.started === null ? 0 : (performance.now() - timer.started) / 1000);
}

function renderTimer() {
  const chair = fitnessType.value === "chair";
  const running = timer.started !== null;
  const elapsed = currentElapsed();
  const expired = chair && elapsed >= DURATION;
  timerDigits.nodeValue = `${(chair ? Math.max(0, DURATION - elapsed) : elapsed).toFixed(1)} `;
  byId("toggle-timer").textContent = running ? "停止計時" : elapsed && !expired ? "繼續計時" : "開始計時";
  byId("reset-timer").disabled = !elapsed && !running;
}

function stopTimer() {
  const elapsed = currentElapsed();
  cancelAnimationFrame(timer.request);
  timer.started = null;
  timer.elapsed = fitnessType.value === "chair" ? Math.min(DURATION, elapsed) : elapsed;
  renderTimer();
}

function resetTimer() {
  stopTimer();
  timer.elapsed = 0;
  renderTimer();
}

function tickTimer() {
  if (fitnessType.value === "chair" && currentElapsed() >= DURATION) {
    stopTimer();
    setMessage("fitness-message", "30 秒到。請填入完成次數。");
    return;
  }
  renderTimer();
  timer.request = requestAnimationFrame(tickTimer);
}

byId("toggle-timer").addEventListener("click", () => {
  if (timer.started !== null) {
    stopTimer();
    if (fitnessType.value === "balance") {
      fitnessValue.value = timer.elapsed.toFixed(1);
      setMessage("fitness-message", "計時已填入成績，可直接儲存。");
    }
    return;
  }
  if (fitnessType.value === "chair" && timer.elapsed >= DURATION) timer.elapsed = 0;
  timer.started = performance.now();
  setMessage("fitness-message", "");
  tickTimer();
});
byId("reset-timer").addEventListener("click", () => {
  resetTimer();
  setMessage("fitness-message", "");
});
byId("fitness-side").addEventListener("change", () => {
  resetTimer();
  fitnessValue.value = "";
  setMessage("fitness-message", "");
});

function showTest() {
  resetTimer();
  const type = fitnessType.value;
  const test = tests[type];
  byId("fitness-guide").textContent = test.guide;
  byId("score-label").textContent = test.label;
  byId("test-timer").hidden = type === "jump";
  byId("side-field").hidden = type !== "balance";
  byId("timer-label").textContent = type === "chair" ? "倒數計時" : "累計時間";
  fitnessValue.value = "";
  fitnessValue.placeholder = test.placeholder;
  fitnessValue.step = test.step;
  setMessage("fitness-message", "");
}
fitnessType.addEventListener("change", showTest);

byId("fitness-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (timer.started !== null) {
    setMessage("fitness-message", "請先停止計時，再儲存成績。", true);
    return;
  }
  const type = fitnessType.value;
  const value = fitnessValue.valueAsNumber;
  if (!Number.isFinite(value) || value < 0) return;
  const side = type === "balance" ? byId("fitness-side").value : "";
  if (recordValue(type, value, side)) {
    fitnessValue.value = "";
    resetTimer();
    setMessage("fitness-message", "已儲存測驗成績。");
  } else {
    setMessage("fitness-message", "無法儲存。請確認瀏覽器允許本機儲存。", true);
  }
});

const video = byId("camera");
const stage = byId("camera-stage");
const view = byId("camera-view");
const enableCamera = byId("enable-camera");
const startButton = byId("start-measurement");
const closeButton = byId("close-camera");
const cancelButton = byId("cancel-measurement");
const context = byId("context");
const demo = byId("demo");

const instructions = "量測時保持靜止，避免說話和轉頭。影像只在此瀏覽器即時處理。";
const explanations = {
  frames: "沒有收到足夠的連續畫面。請保持此分頁開啟，再重新量測。",
  light: "取樣區太暗、過曝或未對準。請使用均勻的正面光，將額頭與雙頰對準框線。",
  motion: "畫面晃動或光線變化過大。請固定裝置，保持靜止後再量測。",
  signal: "未取得穩定的脈搏訊號。請調整光線與臉部位置後重試。",
};
const cameraErrors = {
  NotAllowedError: "攝影機存取遭拒。請確認網站的攝影機權限後重試。",
  NotFoundError: "找不到攝影機。請連接攝影機後重試。",
  NotReadableError: "無法讀取攝影機。請關閉可能正在使用攝影機的應用程式後重試。",
};
const cameraLabels = { off: "攝影機關閉", requesting: "等待攝影機", ready: "攝影機已開啟", measuring: "量測中" };

let mode = "off";
let stream = null;
let requestGeneration = 0;
let measurement = null;
let result = null;

for (const region of REGIONS) {
  Object.assign(byId(`roi-${region.id}`).style, {
    left: `${region.x * 100}%`, top: `${region.y * 100}%`,
    width: `${region.width * 100}%`, height: `${region.height * 100}%`,
  });
}

function fitCameraView() {
  if (!video.videoWidth || view.hidden) return;
  const scale = Math.min(stage.clientWidth / video.videoWidth, stage.clientHeight / video.videoHeight);
  view.style.setProperty("--frame-width", `${video.videoWidth * scale}px`);
  view.style.setProperty("--frame-height", `${video.videoHeight * scale}px`);
}
new ResizeObserver(fitCameraView).observe(stage);
video.addEventListener("resize", fitCameraView);

function setMode(next) {
  const focused = document.activeElement;
  mode = next;
  const active = next === "ready" || next === "measuring";
  enableCamera.hidden = next !== "off";
  startButton.hidden = next !== "ready";
  closeButton.hidden = next !== "ready" && next !== "requesting";
  closeButton.textContent = next === "requesting" ? "取消開啟" : "關閉攝影機";
  cancelButton.hidden = next !== "measuring";
  demo.disabled = next !== "off";
  context.disabled = next === "requesting" || next === "measuring";
  view.hidden = !active;
  byId("camera-empty").hidden = active;
  byId("stage-title").textContent = next === "requesting" ? "等待瀏覽器授權" : "開啟攝影機以開始量測";
  byId("stage-detail").textContent = next === "requesting"
    ? "請在瀏覽器的權限提示中允許攝影機。" : "正面光線均勻，額頭與雙頰對準框線。";
  const badge = byId("camera-state");
  badge.textContent = cameraLabels[next];
  badge.dataset.active = String(active);
  byId("measure-progress").hidden = next !== "measuring";
  fitCameraView();

  const controls = [enableCamera, startButton, closeButton, cancelButton];
  if (controls.includes(focused) && focused.hidden) {
    ({ off: enableCamera, requesting: closeButton, ready: startButton, measuring: cancelButton })[next].focus();
  }
}

function renderResult() {
  byId("heart-result").hidden = !result;
  if (!result) return;
  byId("result-label").textContent = result.demo ? "合成訊號示範" : `估算心率 · ${contexts[result.context]}`;
  byId("result-value").textContent = result.bpm;
  byId("save-heart").hidden = !!result.demo;
  byId("save-heart").disabled = !!result.saved;
  byId("save-heart").textContent = result.saved ? "已儲存" : "儲存心率";
}

function closeCamera(message, error = false) {
  requestGeneration++;
  if (measurement) {
    clearTimeout(measurement.watchdog);
    if (measurement.videoFrames) video.cancelVideoFrameCallback(measurement.frame);
    else cancelAnimationFrame(measurement.frame);
    measurement = null;
  }
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
  setMode("off");
  setMessage("camera-message", message, error);
}

enableCamera.addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    setMessage("camera-message", "目前無法存取攝影機。請在支援攝影機的瀏覽器直接開啟此 HTTPS 網頁。", true);
    return;
  }
  if (document.permissionsPolicy?.allowsFeature("camera") === false ||
      document.featurePolicy?.allowsFeature("camera") === false) {
    setMessage("camera-message", "這個預覽視窗沒有攝影機權限。請在瀏覽器直接開啟網站。", true);
    return;
  }
  result = null;
  renderResult();
  const generation = ++requestGeneration;
  setMode("requesting");
  setMessage("camera-message", "正在等待攝影機權限。");
  try {
    const incoming = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "user" }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    });
    if (generation !== requestGeneration) {
      incoming.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = incoming;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (stream === incoming) closeCamera("攝影機已中斷。請重新開啟再量測。", true);
      });
    }
    video.srcObject = incoming;
    await video.play();
    if (generation !== requestGeneration) return;
    setMode("ready");
    setMessage("camera-message", "先讓額頭和雙頰落在三個框線內，對準後開始量測。");
  } catch (error) {
    if (generation === requestGeneration) {
      const message = cameraErrors[error.name] ?? "攝影機無法啟動。請確認權限與裝置狀態後重試。";
      closeCamera(message, true);
    }
  }
});
closeButton.addEventListener("click", () => closeCamera(instructions));
cancelButton.addEventListener("click", () => closeCamera("已取消量測並關閉攝影機。"));

function completeMeasurement() {
  if (!measurement) return;
  const { samples, situation } = measurement;
  closeCamera("正在分析色彩訊號。");
  const estimate = estimateHeartRate(samples);
  if (!estimate.bpm) {
    setMessage("camera-message", explanations[estimate.reason], true);
    return;
  }
  result = { bpm: estimate.bpm, context: situation };
  renderResult();
  setMessage("camera-message", `估算完成，每分鐘 ${result.bpm} 次。可將結果儲存到評估紀錄。`);
}

startButton.addEventListener("click", () => {
  if (mode !== "ready") return;
  let sample;
  try {
    sample = createSampler();
  } catch {
    closeCamera("瀏覽器無法處理攝影機影像。請使用其他瀏覽器再試一次。", true);
    return;
  }
  const run = {
    samples: [], situation: context.value, videoFrames: typeof video.requestVideoFrameCallback === "function",
  };
  measurement = run;
  byId("progress").value = 0;
  byId("time-left").textContent = `${DURATION} 秒`;
  setMode("measuring");
  setMessage("camera-message", "保持靜止，讓額頭和雙頰留在框線內。");

  let startedAt;
  let lastVideoTime;
  function capture(now, metadata) {
    if (measurement !== run) return;
    startedAt ??= now;
    const elapsed = (now - startedAt) / 1000;
    if (elapsed >= DURATION) {
      completeMeasurement();
      return;
    }

    const videoTime = metadata?.mediaTime ?? video.currentTime;
    const previous = run.samples.at(-1);
    if (video.readyState >= 2 && videoTime !== lastVideoTime && (!previous || elapsed - previous.time >= 1 / 40)) {
      lastVideoTime = videoTime;
      try {
        run.samples.push(sample(video, elapsed));
      } catch {
        closeCamera("無法讀取攝影機影格。請重新開啟攝影機。", true);
        return;
      }
    }
    byId("progress").value = elapsed;
    byId("time-left").textContent = `${Math.ceil(DURATION - elapsed)} 秒`;
    scheduleFrame();
  }

  function scheduleFrame() {
    run.frame = run.videoFrames ? video.requestVideoFrameCallback(capture) : requestAnimationFrame(capture);
  }
  run.watchdog = setTimeout(completeMeasurement, (DURATION + 2) * 1000);
  scheduleFrame();
});

demo.addEventListener("click", () => {
  if (mode !== "off") return;
  const estimate = estimateHeartRate(demoSamples());
  if (estimate.bpm) {
    result = { bpm: estimate.bpm, demo: true };
    renderResult();
    setMessage("camera-message", `合成訊號示範，每分鐘 ${estimate.bpm} 次。攝影機保持關閉。`);
  } else {
    setMessage("camera-message", "示範訊號無法分析。", true);
  }
});

byId("save-heart").addEventListener("click", () => {
  if (!result || result.demo || result.saved) return;
  if (recordValue("heart", result.bpm, result.context)) {
    result.saved = true;
    renderResult();
    setMessage("camera-message", "已儲存心率。");
  } else {
    setMessage("camera-message", "無法儲存。請確認瀏覽器允許本機儲存。", true);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && mode !== "off") closeCamera("離開分頁後已關閉攝影機。");
});
window.addEventListener("pagehide", () => {
  if (mode !== "off") closeCamera(instructions);
});

showTest();
loadRecords();
