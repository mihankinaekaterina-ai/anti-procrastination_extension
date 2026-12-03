const fs = require("fs");
const path = require("path");
const vm = require("vm");
const validation = require("../code-validation.js");

const root = path.resolve(__dirname, "..");
const sandboxSource = fs.readFileSync(path.join(root, "sandbox.js"), "utf8");
const bank = JSON.parse(fs.readFileSync(path.join(root, "task-bank.json"), "utf8"));
const handlers = {};
const pending = new Map();
const blobMap = new Map();
let blobId = 0;

class FakeBlob {
  constructor(parts) { this.source = parts.join(""); }
}
const fakeURL = {
  createObjectURL(blob) {
    const key = `blob:test-${++blobId}`;
    blobMap.set(key, blob.source);
    return key;
  },
  revokeObjectURL() {}
};
class FakeWorker {
  constructor(url) {
    this.onmessage = null;
    this.onerror = null;
    const source = blobMap.get(url);
    queueMicrotask(() => {
      try {
        const self = { postMessage: (data) => this.onmessage?.({ data }) };
        vm.runInNewContext(source, { self, JSON, String, Array, Object, Math, Number, Boolean, RegExp, Error });
      } catch (error) {
        this.onerror?.({ message: error.message });
      }
    });
  }
  postMessage() {}
  terminate() {}
}

const windowStub = {
  parent: { postMessage: (data) => pending.get(data.token)?.(data.result) },
  addEventListener(type, callback) { handlers[type] = callback; }
};
vm.runInNewContext(sandboxSource, {
  window: windowStub,
  parent: windowStub.parent,
  Blob: FakeBlob,
  URL: fakeURL,
  Worker: FakeWorker,
  setTimeout,
  clearTimeout
});

function runExample(language, code) {
  return new Promise((resolve, reject) => {
    const token = `test-${Date.now()}-${Math.random()}`;
    const timeout = setTimeout(() => {
      pending.delete(token);
      reject(new Error("Sandbox response timed out"));
    }, 3000);
    pending.set(token, (result) => {
      clearTimeout(timeout);
      pending.delete(token);
      resolve(result);
    });
    handlers.message({
      source: windowStub.parent,
      data: { type: "run-user-code", token, language, code }
    });
  });
}

(async () => {
  let passed = 0;
  const failures = [];
  for (const level of ["easy", "medium", "hard"]) {
    for (const task of bank.code.levels[level]) {
      const expectedOutputs = validation.getExpectedOutputs(task);
      if (expectedOutputs.length === 0) {
        failures.push(`${level}/${task.title}: отсутствует testCases[].expectedOutput`);
        continue;
      }
      const result = await runExample(task.language, task.placeholder);
      const actual = validation.normalizeOutput((result?.output || []).join("\n"));
      if (!result?.ok || !validation.matchesExpectedOutput(actual, expectedOutputs)) {
        failures.push(`${level}/${task.language}/${task.title}: получено ${JSON.stringify(result)}, ожидалось ${JSON.stringify(expectedOutputs)}`);
        continue;
      }
      passed++;
    }
  }

  // Регрессионный тест именно того случая, на который пожаловался пользователь.
  const cGreeting = bank.code.levels.easy.find((task) => task.language === "C" && /привет/i.test(task.title));
  if (!cGreeting || !validation.matchesExpectedOutput("Привет!", validation.getExpectedOutputs(cGreeting))) {
    failures.push("C: printf(\"Привет!\"); должен приниматься при выводе «Привет!»");
  }

  if (failures.length) {
    throw new Error(`Проверка кода не пройдена (${passed}/15):\n${failures.join("\n")}`);
  }
  console.log(`Code sandbox + expected-output integration: ${passed}/15 заданий пройдены.`);
  console.log("Регрессионная проверка C printf(\"Привет!\"): пройдена.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
