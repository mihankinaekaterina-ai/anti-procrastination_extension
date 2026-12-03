const ACCESS_ALARM = "access-expired";
const RULE_ID_START = 1000;
const MAX_MANAGED_DOMAINS = 100;
const TASK_SESSION_PREFIX = "taskSession_";
const PENDING_PREFIX = "pending_";
let ruleSyncQueue = Promise.resolve();

const DEFAULT_BLOCKED_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "instagram.com",
  "tiktok.com",
  "twitch.tv",
  "vk.ru"
];

const DEFAULT_SETTINGS = {
  taskTypes: { read: true, solve: true, code: true },
  rewardMinutes: 15,
  difficulty: "easy"
};

const DEFAULT_STATS = { completedTasks: 0, earnedMinutes: 0 };

function dateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function trimDailyStats(dailyStats) {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 6);
  const cutoffKey = dateKey(cutoff);
  return Object.fromEntries(
    Object.entries(dailyStats || {})
      .filter(([key]) => key >= cutoffKey)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

async function ensureDefaults() {
  const data = await chrome.storage.local.get([
    "settings", "stats", "blockedDomains", "dailyStats", "unlockUntil", "accessUntil"
  ]);
  const updates = {};
  if (!data.settings) updates.settings = DEFAULT_SETTINGS;
  if (!data.stats) updates.stats = DEFAULT_STATS;
  if (!Array.isArray(data.blockedDomains)) updates.blockedDomains = DEFAULT_BLOCKED_DOMAINS;
  if (!data.dailyStats || typeof data.dailyStats !== "object") updates.dailyStats = {};

  // Миграция времени доступа из предыдущих версий.
  if (typeof data.unlockUntil !== "number" && typeof data.accessUntil === "number") {
    updates.unlockUntil = data.accessUntil;
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  if (data.accessUntil !== undefined) await chrome.storage.local.remove("accessUntil");
}

async function getBlockedDomains() {
  const data = await chrome.storage.local.get("blockedDomains");
  const domains = Array.isArray(data.blockedDomains) ? data.blockedDomains : DEFAULT_BLOCKED_DOMAINS;
  return [...new Set(domains.map((domain) => String(domain).toLowerCase()).filter(Boolean))]
    .slice(0, MAX_MANAGED_DOMAINS);
}

function urlMatchesDomain(url, domains) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

async function syncBlockingRules() {
  const data = await chrome.storage.local.get("unlockUntil");
  const unlockUntil = Number(data.unlockUntil) || 0;
  const domains = await getBlockedDomains();
  const shouldBlock = unlockUntil <= Date.now();
  const currentRules = await chrome.declarativeNetRequest.getDynamicRules();
  const managedIds = currentRules
    .filter((rule) => rule.id >= RULE_ID_START && rule.id < RULE_ID_START + MAX_MANAGED_DOMAINS)
    .map((rule) => rule.id);

  const addRules = shouldBlock ? domains.map((domain, index) => ({
    id: RULE_ID_START + index,
    priority: 1,
    action: {
      type: "redirect",
      redirect: { extensionPath: "/blocked.html" }
    },
    condition: {
      requestDomains: [domain],
      resourceTypes: ["main_frame"]
    }
  })) : [];

  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: managedIds,
    addRules
  });

  await chrome.alarms.clear(ACCESS_ALARM);
  if (!shouldBlock) {
    await chrome.alarms.create(ACCESS_ALARM, { when: unlockUntil });
  } else if (unlockUntil) {
    await chrome.storage.local.set({ unlockUntil: 0 });
  }
}

function queueSyncBlockingRules() {
  ruleSyncQueue = ruleSyncQueue.catch(() => {}).then(syncBlockingRules);
  return ruleSyncQueue;
}

async function settleRest(force = false) {
  const data = await chrome.storage.local.get(["unlockUntil", "activeRest", "dailyStats"]);
  const unlockUntil = Number(data.unlockUntil) || 0;
  const activeRest = data.activeRest;
  if (!activeRest || (!force && unlockUntil > Date.now())) return { settled: false };

  const endedAt = Math.min(Date.now(), Number(activeRest.unlockUntil) || Date.now());
  const startedAt = Number(activeRest.startedAt) || endedAt;
  const elapsedMinutes = Math.max(0, Math.round((endedAt - startedAt) / 60000));
  const dailyStats = trimDailyStats(data.dailyStats || {});
  const today = dateKey(new Date(endedAt));
  dailyStats[today] ||= { completedTasks: 0, restMinutes: 0 };
  dailyStats[today].restMinutes = (dailyStats[today].restMinutes || 0) + elapsedMinutes;

  await chrome.storage.local.set({
    unlockUntil: 0,
    activeRest: null,
    dailyStats: trimDailyStats(dailyStats)
  });
  return { settled: true, elapsedMinutes };
}

async function reconcileOnStart() {
  await ensureDefaults();
  const data = await chrome.storage.local.get("unlockUntil");
  if ((Number(data.unlockUntil) || 0) <= Date.now()) {
    await settleRest(false);
  }
  await queueSyncBlockingRules();
}

async function grantTemporaryAccess(tabId) {
  await ensureDefaults();
  await settleRest(false);
  const now = Date.now();
  const data = await chrome.storage.local.get(["settings", "stats", "dailyStats", "unlockUntil"]);
  const minutes = Math.max(1, Math.min(60, Number(data.settings?.rewardMinutes) || 15));
  const unlockUntil = now + minutes * 60 * 1000;
  const stats = { ...DEFAULT_STATS, ...(data.stats || {}) };
  stats.completedTasks += 1;
  stats.earnedMinutes += minutes;

  const dailyStats = trimDailyStats(data.dailyStats || {});
  const today = dateKey(new Date(now));
  dailyStats[today] ||= { completedTasks: 0, restMinutes: 0 };
  dailyStats[today].completedTasks += 1;

  await chrome.storage.local.set({
    unlockUntil,
    activeRest: { startedAt: now, unlockUntil, plannedMinutes: minutes },
    stats,
    dailyStats: trimDailyStats(dailyStats)
  });

  if (Number.isInteger(tabId)) {
    await chrome.storage.local.remove([`${PENDING_PREFIX}${tabId}`, `${TASK_SESSION_PREFIX}${tabId}`]);
  }
  await queueSyncBlockingRules();
  return { ok: true, unlockUntil, rewardMinutes: minutes };
}

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  (async () => {
    const data = await chrome.storage.local.get("unlockUntil");
    if ((Number(data.unlockUntil) || 0) > Date.now()) return;
    const domains = await getBlockedDomains();
    if (!urlMatchesDomain(details.url, domains)) return;
    await chrome.storage.local.set({ [`${PENDING_PREFIX}${details.tabId}`]: details.url });
  })().catch(console.error);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.remove([`${PENDING_PREFIX}${tabId}`, `${TASK_SESSION_PREFIX}${tabId}`]).catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ACCESS_ALARM) return;
  settleRest(false).then(queueSyncBlockingRules).catch(console.error);
});

chrome.runtime.onInstalled.addListener(() => {
  reconcileOnStart().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  reconcileOnStart().catch(console.error);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "complete-task") {
    const tabId = Number.isInteger(sender.tab?.id) ? sender.tab.id : message.tabId;
    grantTemporaryAccess(tabId)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "settings-updated" || message?.type === "domains-updated") {
    queueSyncBlockingRules()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "end-rest") {
    settleRest(true)
      .then(async (result) => {
        await queueSyncBlockingRules();
        sendResponse({ ok: true, ...result });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "get-status") {
    chrome.storage.local.get([
      "settings", "stats", "dailyStats", "blockedDomains", "unlockUntil", "activeRest"
    ])
      .then((data) => sendResponse({
        settings: data.settings || DEFAULT_SETTINGS,
        stats: data.stats || DEFAULT_STATS,
        dailyStats: trimDailyStats(data.dailyStats || {}),
        blockedDomains: data.blockedDomains || DEFAULT_BLOCKED_DOMAINS,
        unlockUntil: Number(data.unlockUntil) || 0,
        activeRest: data.activeRest || null
      }))
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  return false;
});

// Service Worker может выгружаться Chrome. При каждом запуске проверяем timestamp
// и восстанавливаем alarm, поэтому отсчёт отдыха не зависит от жизни worker.
reconcileOnStart().catch(console.error);
