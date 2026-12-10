const taskType = document.getElementById("taskType");
const taskTitle = document.getElementById("taskTitle");
const taskDescription = document.getElementById("taskDescription");
const taskContent = document.getElementById("taskContent");
const feedback = document.getElementById("feedback");
const completeButton = document.getElementById("completeTask");
const sandboxFrame = document.getElementById("codeSandbox");

const DIFFICULTY_LABELS = {
  easy: "ПРОСТОЙ УРОВЕНЬ",
  medium: "СРЕДНИЙ УРОВЕНЬ",
  hard: "СЛОЖНЫЙ УРОВЕНЬ"
};

let taskBank = null;
let selectedType = null;
let selectedTask = null;

let currentTaskIndex = 0;
let currentDifficulty = "easy";
let taskSessionCreatedAt = Date.now();

let currentTabId = null;
let returnUrl = "https://www.youtube.com/";
let readReadyAt = 0;
let isSubmitting = false;
let readingInterval = null;
let resolveSandboxReady;
const sandboxReady = new Promise((resolve) => { resolveSandboxReady = resolve; });
window.addEventListener("message", (event) => {
  if (event.source === sandboxFrame?.contentWindow && event.data?.type === "sandbox-ready") {
    resolveSandboxReady();
  }
});

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(response);
    });
  });
}

function getCurrentTab() {
  return new Promise((resolve) => chrome.tabs.getCurrent((tab) => resolve(tab || null)));
}

function getRandomIndex(items) {
  return Math.floor(Math.random() * items.length);
}

async function loadTaskBank() {
  const response = await fetch(chrome.runtime.getURL("task-bank.json"));
  if (!response.ok) throw new Error("Не удалось загрузить банк заданий.");
  return response.json();
}

async function saveTaskSession() {
  if (!Number.isInteger(currentTabId)) return;

  await chrome.storage.local.set({
    [`taskSession_${currentTabId}`]: {
      type: selectedType,
      difficulty: currentDifficulty,
      taskIndex: currentTaskIndex,
      createdAt: taskSessionCreatedAt,
      readReadyAt
    }
  });
}


async function initialize() {
  taskBank = await loadTaskBank();

  const tab = await getCurrentTab();
  currentTabId = tab?.id ?? null;

  const data = await chrome.storage.local.get(["settings"]);
  const settings = data.settings || {};

  const enabled = settings.taskTypes || {
    read: true,
    solve: true,
    code: true
  };

  const availableTypes = Object.keys(taskBank)
    .filter((type) => enabled[type]);

  if (!availableTypes.length) {
    availableTypes.push("read");
  }

  currentDifficulty = taskBank.read.levels[settings.difficulty]
    ? settings.difficulty
    : "easy";

  if (Number.isInteger(currentTabId)) {
    const pendingKey = `pending_${currentTabId}`;
    const sessionKey = `taskSession_${currentTabId}`;

    const saved = await chrome.storage.local.get([
      pendingKey,
      sessionKey
    ]);

    let pending = saved[pendingKey];

    // Повторно проверяем исходный адрес,
    // если запись ещё не успела завершиться.
    for (
      let attempt = 0;
      attempt < 12 && typeof pending !== "string";
      attempt++
    ) {
      await new Promise(resolve => setTimeout(resolve, 100));

      const retry = await chrome.storage.local.get(pendingKey);
      pending = retry[pendingKey];
    }

    if (
      typeof pending === "string" &&
      /^https?:\/\//i.test(pending)
    ) {
      returnUrl = pending;
    } else if (/^https?:\/\//i.test(document.referrer)) {
      returnUrl = document.referrer;
    }

    const oldSession = saved[sessionKey];
    const oldTaskIndex = Number(oldSession?.taskIndex);

    const sessionIsValid =
      oldSession &&
      availableTypes.includes(oldSession.type) &&
      oldSession.difficulty === currentDifficulty &&
      Number.isInteger(oldTaskIndex) &&
      taskBank[oldSession.type]?.levels[currentDifficulty]?.[oldTaskIndex] &&
      Date.now() - Number(oldSession.createdAt) < 60 * 60 * 1000;

    if (sessionIsValid) {
      selectedType = oldSession.type;
      currentTaskIndex = oldTaskIndex;

      selectedTask =
        taskBank[selectedType].levels[currentDifficulty][currentTaskIndex];

      taskSessionCreatedAt =
        Number(oldSession.createdAt) || Date.now();

      readReadyAt = Number(oldSession.readReadyAt) || 0;

      // Для старых сессий устанавливаем минимум 60 секунд.
      if (selectedType === "read") {
        const storedReadingMs =
          readReadyAt - taskSessionCreatedAt;

        if (storedReadingMs < 60 * 1000) {
          taskSessionCreatedAt = Date.now();
          readReadyAt = taskSessionCreatedAt + 60 * 1000;

          await saveTaskSession();
        }
      }

    } else {
      selectedType =
        availableTypes[getRandomIndex(availableTypes)];

      const tasks =
        taskBank[selectedType].levels[currentDifficulty];

      currentTaskIndex = getRandomIndex(tasks);
      selectedTask = tasks[currentTaskIndex];

      taskSessionCreatedAt = Date.now();

      readReadyAt = selectedType === "read"
        ? taskSessionCreatedAt +
          Math.max(60, Number(selectedTask.readSeconds) || 60) * 1000
        : 0;

      await saveTaskSession();
    }

  } else {
    selectedType =
      availableTypes[getRandomIndex(availableTypes)];

    const tasks =
      taskBank[selectedType].levels[currentDifficulty];

    currentTaskIndex = getRandomIndex(tasks);
    selectedTask = tasks[currentTaskIndex];

    taskSessionCreatedAt = Date.now();

    readReadyAt = selectedType === "read"
      ? taskSessionCreatedAt +
        Math.max(60, Number(selectedTask.readSeconds) || 60) * 1000
      : 0;
  }

  renderTask(currentDifficulty);
}

async function advanceToNextTask() {
  const tasks =
    taskBank[selectedType].levels[currentDifficulty];

  if (!Array.isArray(tasks) || tasks.length === 0) {
    feedback.textContent =
      "Не удалось загрузить следующее задание. Обновите страницу.";

    return;
  }

  // Переходим к следующему заданию того же раздела и уровня.
  // После последнего задания возвращаемся к первому.

  currentTaskIndex = TaskFlow.getNextTaskIndex(
    currentTaskIndex,
    tasks.length
  );

  selectedTask = tasks[currentTaskIndex];

  taskSessionCreatedAt = Date.now();

  // Для нового задания на чтение запускается новая минута.
  readReadyAt = selectedType === "read"
    ? taskSessionCreatedAt +
      Math.max(60, Number(selectedTask.readSeconds) || 60) * 1000
    : 0;

  await saveTaskSession();

  renderTask(currentDifficulty);

  feedback.textContent =
    "Ответ неверный. Появилось следующее задание того же уровня. Продолжайте, пока не ответите правильно.";
}

function createAnswerOptions(task, disabled = false) {
  const question = document.createElement("section");
  question.className = "question-block";

  const questionTitle = document.createElement("h3");
  questionTitle.className = "question-title";
  questionTitle.textContent = selectedType === "read" ? "Проверьте себя по прочитанному" : "Выберите правильный ответ";

  const questionText = document.createElement("p");
  questionText.className = "question-text";
  questionText.textContent = task.question || task.title;

  const answers = document.createElement("div");
  answers.className = "answer-list";
  task.answers.forEach((answer, index) => {
    const label = document.createElement("label");
    label.className = "answer-option";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "answer";
    input.value = answer;
    input.id = `answer-${index}`;
    input.disabled = disabled;
    const answerText = document.createElement("span");
    answerText.textContent = answer;
    label.append(input, answerText);
    answers.appendChild(label);
  });
  question.append(questionTitle, questionText, answers);
  taskContent.appendChild(question);
}


function updateReadingTimer() {
  const timer = document.getElementById("readingTimer");

  if (!timer) return;

  const remaining = Math.max(
    0,
    Math.ceil((readReadyAt - Date.now()) / 1000)
  );

  if (remaining > 0) {
    timer.textContent =
      `Минимальное время чтения — 1 минута. Осталось: ${remaining} сек.`;

    completeButton.disabled = true;

  } else {
    timer.textContent =
      "Одна минута чтения прошла. Ответьте на контрольный вопрос.";

    completeButton.disabled = false;

    document.querySelectorAll('input[name="answer"]')
      .forEach(input => {
        input.disabled = false;
      });

    if (readingInterval) {
      clearInterval(readingInterval);
    }

    readingInterval = null;
  }
}

function renderTask(difficulty) {
  taskType.textContent = `${taskBank[selectedType].type} · ${DIFFICULTY_LABELS[difficulty]} · ${selectedTask.language}`;
  taskTitle.textContent = selectedTask.title;
  taskDescription.textContent = selectedTask.description;
  taskContent.replaceChildren();
  feedback.textContent = "";
  completeButton.disabled = false;
  completeButton.textContent = "Проверить и получить время отдыха";

  if (selectedType === "read") {
    const timer = document.createElement("p");
    timer.id = "readingTimer";
    timer.className = "reading-timer";
    taskContent.appendChild(timer);

    const link = document.createElement("a");
    link.className = "task-link";
    link.href = selectedTask.link;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = selectedTask.linkText;
    taskContent.appendChild(link);
    createAnswerOptions(selectedTask, Date.now() < readReadyAt);
    updateReadingTimer();
    if (Date.now() < readReadyAt) readingInterval = setInterval(updateReadingTimer, 1000);
  }

  if (selectedType === "solve") {
    const code = document.createElement("pre");
    code.className = "task-code";
    code.textContent = selectedTask.code;
    taskContent.appendChild(code);
    createAnswerOptions(selectedTask);
  }

  if (selectedType === "code") {
    const textarea = document.createElement("textarea");
    textarea.id = "codeAnswer";
    textarea.className = "code-input";
    textarea.placeholder = selectedTask.placeholder;
    textarea.spellcheck = false;
    textarea.maxLength = 2000;
    taskContent.appendChild(textarea);
    const note = document.createElement("p");
    note.className = "sandbox-note";
    note.textContent = "Код запускается в изолированной среде. Для Python и C поддерживаются учебные конструкции заданий банка.";
    taskContent.appendChild(note);
  }
}


function isCorrectAnswer() {
  const answer =
    document.querySelector('input[name="answer"]:checked');

  if (!answer) {
    feedback.textContent =
      "Выберите один из вариантов ответа.";

    return null;
  }

  return answer.value === selectedTask.correct;
}

async function runCodeInSandbox(language, code) {
  await Promise.race([
    sandboxReady,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Изолированная среда не загрузилась.")), 2500))
  ]);
  return new Promise((resolve, reject) => {
    if (!sandboxFrame?.contentWindow) {
      reject(new Error("Изолированная среда ещё не загружена. Обновите страницу задания."));
      return;
    }
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let finished = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      window.removeEventListener("message", onMessage);
      clearTimeout(watchdog);
      callback(value);
    };
    const onMessage = (event) => {
      if (event.source !== sandboxFrame.contentWindow || event.data?.token !== token) return;
      finish(resolve, event.data.result);
    };
    const watchdog = setTimeout(() => {
      finish(reject, new Error("Время выполнения кода превышено. Проверьте программу и попробуйте снова."));
    }, 2500);
    window.addEventListener("message", onMessage);
    sandboxFrame.contentWindow.postMessage({ type: "run-user-code", token, language, code }, "*");
  });
}

async function checkCodeAnswer() {
  const code = document.getElementById("codeAnswer")?.value || "";
  if (!code.trim()) {
    feedback.textContent = "Введите строку кода.";
    return false;
  }
  const result = await runCodeInSandbox(selectedTask.language, code);
  if (!result?.ok) {
    feedback.textContent = result?.error || "Не удалось выполнить код. Проверьте синтаксис.";
    return false;
  }
  const actual = TaskCodeValidation.normalizeOutput((result.output || []).join("\n"));
  const expectedOutputs = TaskCodeValidation.getExpectedOutputs(selectedTask);
  if (expectedOutputs.length === 0) {
    feedback.textContent = "Для этого задания не задан ожидаемый результат. Сообщите разработчикам.";
    return false;
  }
  if (!TaskCodeValidation.matchesExpectedOutput(actual, expectedOutputs)) {
    const expectedText = expectedOutputs.map((value) => value || "пустой вывод").join(" или ");
    feedback.textContent = `Программа выполнилась, но результат не совпал с ожидаемым. Ожидалось: ${expectedText}. Получено: ${actual || "пустой вывод"}. Попробуйте ещё раз.`;
    return false;
  }
  feedback.textContent = `Код выполнен. Получен ожидаемый результат: ${actual}`;
  return true;
}


async function completeTask() {
  if (isSubmitting) return;

  // Проверка времени чтения
  if (
    selectedType === "read" &&
    Date.now() < readReadyAt
  ) {
    updateReadingTimer();

    feedback.textContent =
      "Сначала завершите минимальное время чтения.";

    return;
  }

  // Проверка заданий с вариантами ответа
  if (selectedType === "read" || selectedType === "solve") {
    const answerIsCorrect = isCorrectAnswer();

    if (answerIsCorrect === null) return;

    if (!answerIsCorrect) {
      isSubmitting = true;
      completeButton.disabled = true;

      completeButton.textContent =
        "Загружаем следующее задание...";

      try {
        await advanceToNextTask();

      } catch (error) {
        feedback.textContent =
          `Не удалось открыть следующее задание: ${error.message}`;

        completeButton.disabled = false;

        completeButton.textContent =
          "Проверить и получить время отдыха";

      } finally {
        isSubmitting = false;
      }

      return;
    }
  }

  // Проверка написанного кода
  if (selectedType === "code") {
    const code =
      document.getElementById("codeAnswer")?.value || "";

    if (!code.trim()) {
      feedback.textContent =
        "Введите код, чтобы перейти к проверке.";

      return;
    }

    isSubmitting = true;
    completeButton.disabled = true;

    completeButton.textContent = "Выполняем код...";

    try {
      if (!(await checkCodeAnswer())) {
        completeButton.textContent =
          "Загружаем следующее задание...";

        try {
          await advanceToNextTask();

        } finally {
          isSubmitting = false;
        }

        return;
      }

    } catch (error) {
      feedback.textContent = error.message;

      completeButton.disabled = false;

      completeButton.textContent =
        "Проверить и получить время отдыха";

      isSubmitting = false;

      return;
    }
  }

  // Если ответ правильный — открываем доступ
  isSubmitting = true;
  completeButton.disabled = true;

  completeButton.textContent = "Открываем доступ...";

  try {
    const response = await sendMessage({
      type: "complete-task",
      tabId: currentTabId
    });

    if (!response?.ok) {
      throw new Error(
        response?.error || "Не удалось открыть доступ."
      );
    }

    taskTitle.textContent =
      "Отлично! Задание выполнено 🎉";

    taskDescription.textContent =
      `Доступ открыт на ${response.rewardMinutes} минут. Возвращаем вас на исходную страницу…`;

    taskContent.replaceChildren();

    completeButton.textContent =
      "Переход на исходную страницу…";

    completeButton.disabled = true;
    feedback.textContent = "";

    setTimeout(
      () => window.location.assign(returnUrl),
      700
    );

  } catch (error) {
    feedback.textContent = error.message;

    completeButton.disabled = false;

    completeButton.textContent =
      "Попробовать ещё раз";

    isSubmitting = false;
  }
}

completeButton.addEventListener("click", completeTask);
initialize().catch((error) => {
  taskTitle.textContent = "Не удалось загрузить задание";
  taskDescription.textContent = error.message;
  completeButton.disabled = true;
});
