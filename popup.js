const DEFAULT_BLOCKED_DOMAINS = [
  "youtube.com", "youtu.be", "youtube-nocookie.com", "instagram.com",
  "tiktok.com", "twitch.tv", "vk.ru"
];

const elements = {
  statusText: document.getElementById("statusText"),
  statusHint: document.getElementById("statusHint"),
  endRest: document.getElementById("endRest"),
  tasksDone: document.getElementById("tasksDone"),
  minutesEarned: document.getElementById("minutesEarned"),
  streakCount: document.getElementById("streakCount"),
  chart: document.getElementById("productivityChart"),
  chartEmpty: document.getElementById("chartEmpty"),
  taskRead: document.getElementById("taskRead"),
  taskSolve: document.getElementById("taskSolve"),
  taskCode: document.getElementById("taskCode"),
  rewardMinutes: document.getElementById("rewardMinutes"),
  difficultyLevel: document.getElementById("difficultyLevel"),
  saveSettings: document.getElementById("saveSettings"),
  saveMessage: document.getElementById("saveMessage"),
  domainForm: document.getElementById("domainForm"),
  domainInput: document.getElementById("domainInput"),
  addDomain: document.getElementById("addDomain"),
  domainMessage: document.getElementById("domainMessage"),
  domainList: document.getElementById("domainList")
};

let currentStatus = null;
let currentDomains = [];

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(response);
    });
  });
}

function formatRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} мин ${String(seconds).padStart(2, "0")} сек`;
}

function renderStatus() {
  if (!currentStatus) return;
  const remaining = currentStatus.unlockUntil - Date.now();
  const active = remaining > 0;
  if (active) {
    elements.statusText.textContent = "Доступ к развлечениям открыт";
    elements.statusHint.textContent = `Осталось: ${formatRemaining(remaining)}`;
    elements.endRest.hidden = false;
  } else {
    elements.statusText.textContent = "Сайты отдыха заблокированы";
    elements.statusHint.textContent = "Выполните небольшое задание, чтобы получить доступ";
    elements.endRest.hidden = true;
  }
}

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildLastSevenDays(dailyStats) {
  const result = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let offset = 6; offset >= 0; offset--) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const key = localDateKey(date);
    result.push({
      key,
      label: date.toLocaleDateString("ru-RU", { weekday: "short" }).replace(".", ""),
      tasks: Number(dailyStats?.[key]?.completedTasks) || 0,
      rest: Number(dailyStats?.[key]?.restMinutes) || 0
    });
  }
  return result;
}

function calculateStreak(dailyStats) {
  const days = buildLastSevenDays(dailyStats).reverse();
  let streak = 0;
  // Если сегодня ещё не было заданий, считаем серию от вчерашнего дня.
  let index = days[0]?.tasks > 0 ? 0 : 1;
  for (; index < days.length; index++) {
    if (days[index].tasks <= 0) break;
    streak++;
  }
  return streak;
}

function renderChart(dailyStats) {
  const days = buildLastSevenDays(dailyStats);
  const maxTasks = Math.max(1, ...days.map((day) => day.tasks));
  const maxRest = Math.max(1, ...days.map((day) => day.rest));
  elements.chart.replaceChildren();

  days.forEach((day) => {
    const column = document.createElement("div");
    column.className = "chart-day";

    const bars = document.createElement("div");
    bars.className = "chart-bars";

    const taskBar = document.createElement("span");
    taskBar.className = "chart-bar task-bar";
    taskBar.style.height = `${day.tasks ? Math.max(5, day.tasks / maxTasks * 66) : 2}px`;
    taskBar.title = `Заданий: ${day.tasks}`;

    const restBar = document.createElement("span");
    restBar.className = "chart-bar rest-bar";
    restBar.style.height = `${day.rest ? Math.max(5, day.rest / maxRest * 66) : 2}px`;
    restBar.title = `Минут отдыха: ${day.rest}`;

    const label = document.createElement("span");
    label.className = "chart-day-label";
    label.textContent = day.label;

    bars.append(taskBar, restBar);
    column.append(bars, label);
    elements.chart.appendChild(column);
  });

  const hasData = days.some((day) => day.tasks > 0 || day.rest > 0);
  elements.chartEmpty.hidden = hasData;
  elements.streakCount.textContent = String(calculateStreak(dailyStats));
}

function normalizeDomainInput(value) {
  const raw = String(value || "").trim();
  if (!raw || /\s/.test(raw)) throw new Error("Введите домен без пробелов.");

  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error("Не удалось распознать адрес сайта.");
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Разрешены только адреса сайтов http:// или https://.");
  }

  const domain = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const validDomain = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  if (!validDomain.test(domain)) throw new Error("Введите корректный домен, например example.com.");
  return domain;
}

function renderDomains(domains) {
  currentDomains = [...domains];
  elements.domainList.replaceChildren();
  domains.forEach((domain) => {
    const item = document.createElement("li");
    item.className = "domain-item";
    const name = document.createElement("span");
    name.textContent = domain;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-domain";
    remove.textContent = "Удалить";
    remove.setAttribute("aria-label", `Удалить ${domain}`);
    remove.addEventListener("click", () => removeDomain(domain));
    item.append(name, remove);
    elements.domainList.appendChild(item);
  });
}

async function refreshStatus() {
  const response = await sendMessage({ type: "get-status" });
  if (response?.error) throw new Error(response.error);
  currentStatus = { unlockUntil: Number(response.unlockUntil) || 0 };
  renderStatus();
  elements.tasksDone.textContent = String(response.stats?.completedTasks || 0);
  elements.minutesEarned.textContent = String(response.stats?.earnedMinutes || 0);
  renderChart(response.dailyStats || {});
  renderDomains(response.blockedDomains || DEFAULT_BLOCKED_DOMAINS);
  return response;
}

async function loadSettings() {
  const data = await chrome.storage.local.get("settings");
  const settings = data.settings || {
    taskTypes: { read: true, solve: true, code: true },
    rewardMinutes: 15,
    difficulty: "easy"
  };
  elements.taskRead.checked = Boolean(settings.taskTypes?.read);
  elements.taskSolve.checked = Boolean(settings.taskTypes?.solve);
  elements.taskCode.checked = Boolean(settings.taskTypes?.code);
  elements.rewardMinutes.value = String(settings.rewardMinutes || 15);
  elements.difficultyLevel.value = ["easy", "medium", "hard"].includes(settings.difficulty) ? settings.difficulty : "easy";
}

async function addDomain(domain) {
  // Запрос разрешения выполняется первым действием обработчика отправки формы,
  // пока браузер ещё считает вызов пользовательским действием.
  const isDefault = DEFAULT_BLOCKED_DOMAINS.includes(domain);
  const originPattern = `*://*.${domain}/*`;
  if (!isDefault) {
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error("Chrome не выдал разрешение. Сайт не добавлен.");
  }

  const data = await chrome.storage.local.get("blockedDomains");
  const domains = Array.isArray(data.blockedDomains) ? data.blockedDomains : DEFAULT_BLOCKED_DOMAINS;
  if (domains.includes(domain)) throw new Error("Этот сайт уже есть в списке.");
  if (domains.length >= 100) throw new Error("Можно добавить не более 100 сайтов.");

  await chrome.storage.local.set({ blockedDomains: [...domains, domain] });
  const result = await sendMessage({ type: "domains-updated" });
  if (!result?.ok) throw new Error(result?.error || "Не удалось обновить правила блокировки.");
  await refreshStatus();
}

async function removeDomain(domain) {
  try {
    const data = await chrome.storage.local.get("blockedDomains");
    const domains = Array.isArray(data.blockedDomains) ? data.blockedDomains : DEFAULT_BLOCKED_DOMAINS;
    const updated = domains.filter((item) => item !== domain);
    await chrome.storage.local.set({ blockedDomains: updated });
    const result = await sendMessage({ type: "domains-updated" });
    if (!result?.ok) throw new Error(result?.error || "Не удалось обновить правила блокировки.");

    if (!DEFAULT_BLOCKED_DOMAINS.includes(domain)) {
      await chrome.permissions.remove({ origins: [`*://*.${domain}/*`] });
    }
    elements.domainMessage.textContent = `Сайт ${domain} удалён из списка.`;
    elements.domainMessage.className = "message success-message";
    await refreshStatus();
  } catch (error) {
    elements.domainMessage.textContent = error.message;
    elements.domainMessage.className = "message";
  }
}

elements.domainForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.domainMessage.textContent = "";
  try {
    const domain = normalizeDomainInput(elements.domainInput.value);
    if (currentDomains.includes(domain)) throw new Error("Этот сайт уже есть в списке.");
    if (currentDomains.length >= 100) throw new Error("Можно добавить не более 100 сайтов.");
    await addDomain(domain);
    elements.domainInput.value = "";
    elements.domainMessage.textContent = `Сайт ${domain} добавлен.`;
    elements.domainMessage.className = "message success-message";
  } catch (error) {
    elements.domainMessage.textContent = error.message;
    elements.domainMessage.className = "message";
  }
});

elements.saveSettings.addEventListener("click", async () => {
  const taskTypes = {
    read: elements.taskRead.checked,
    solve: elements.taskSolve.checked,
    code: elements.taskCode.checked
  };
  if (!Object.values(taskTypes).some(Boolean)) {
    elements.saveMessage.textContent = "Выберите хотя бы один тип задания.";
    return;
  }
  const settings = {
    taskTypes,
    rewardMinutes: Number(elements.rewardMinutes.value),
    difficulty: elements.difficultyLevel.value
  };
  try {
    await chrome.storage.local.set({ settings });
    const result = await sendMessage({ type: "settings-updated" });
    if (!result?.ok) throw new Error(result?.error || "Не удалось сохранить настройки.");
    elements.saveMessage.textContent = "Настройки сохранены.";
    elements.saveMessage.className = "message success-message";
  } catch (error) {
    elements.saveMessage.textContent = error.message;
    elements.saveMessage.className = "message";
  }
});

elements.endRest.addEventListener("click", async () => {
  elements.endRest.disabled = true;
  try {
    const result = await sendMessage({ type: "end-rest" });
    if (!result?.ok) throw new Error(result?.error || "Не удалось завершить отдых.");
    await refreshStatus();
  } catch (error) {
    elements.statusHint.textContent = error.message;
  } finally {
    elements.endRest.disabled = false;
  }
});

Promise.all([loadSettings(), refreshStatus()]).catch((error) => {
  elements.statusText.textContent = "Не удалось загрузить данные";
  elements.statusHint.textContent = error.message;
});

// Интервал обновляет только цифры в интерфейсе Popup. Сам доступ контролирует chrome.alarms.
setInterval(renderStatus, 1000);
