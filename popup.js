// popup.js — 扩展弹窗控制脚本：切换倍速、启动/停止任务、同步运行状态
const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12, 16];

const speedSelect = document.getElementById("speed");
const statusEl = document.getElementById("status");
const startBtn = document.getElementById("start");
const stopBtn = document.getElementById("stop");

const getStorage = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
const setStorage = (obj) => new Promise((resolve) => chrome.storage.local.set(obj, resolve));

// 安全发送后台消息
function sendBg(msg) {
  try {
    chrome.runtime.sendMessage(msg, () => {});
  } catch (e) {}
}

// 刷新弹窗中的倍速选择、状态文字与按钮禁用状态
async function refresh() {
  const { speed, running } = await getStorage(["speed", "running"]);
  speedSelect.value = String(speed ?? 7);
  statusEl.textContent = running ? "干活中…" : "牛牛已就位";
  startBtn.disabled = !!running;
}

// 填充倍速下拉框选项
for (const s of SPEED_OPTIONS) {
  const opt = document.createElement("option");
  opt.value = String(s);
  opt.textContent = s + "x" + (s === 7 ? " (更适合CE宝宝体质)" : "");
  speedSelect.appendChild(opt);
}

// 修改倍速时保存到本地存储并通知后台
speedSelect.addEventListener("change", async () => {
  const val = parseFloat(speedSelect.value);
  await setStorage({ speed: val });
  sendBg({ cmd: "setSpeed", speed: val });
});

// 点击“牛马干活”：找到课程列表页标签页并发送启动指令
startBtn.addEventListener("click", async () => {
  const tabs = await chrome.tabs.query({});
  const listTab = tabs.find(
    (t) => t.url && t.url.includes("onlinestudy.ceic.com") && t.url.includes("traineeView")
  );
  if (!listTab) {
    statusEl.textContent = "请先打开课程列表页";
    return;
  }
  try {
    await chrome.tabs.sendMessage(listTab.id, { cmd: "uiStart" });
    await chrome.tabs.update(listTab.id, { active: true });
    statusEl.textContent = "已启动";
  } catch (e) {
    statusEl.textContent = "启动失败，请在列表页用浮动面板";
  }
  refresh();
});

// 点击“开摆”：停止任务并更新状态
stopBtn.addEventListener("click", async () => {
  await setStorage({ running: false, pendingTabId: null, pendingKind: null });
  sendBg({ cmd: "stop" });
  statusEl.textContent = "已躺平";
  refresh();
});

// 存储变化时自动刷新弹窗显示
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") refresh();
});

// 打开弹窗时立即刷新一次
refresh();