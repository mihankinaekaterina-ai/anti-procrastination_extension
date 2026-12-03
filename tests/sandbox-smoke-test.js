const fs = require("fs");
const path = require("path");
const vm = require("vm");
const sandboxSource = fs.readFileSync(path.join(__dirname, "..", "sandbox.js"), "utf8");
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

const examples = [
  ["JavaScript", 'console.log("Привет!")', "Привет!"],
  ["Python", "print ( 'Привет!' )", "Привет!"],
  ["C", 'printf("Привет!");', "Привет!"],
  ["JavaScript", "console.log(2 + 3)", "5"],
  ["Python", "print(4+1)", "5"],
  ["JavaScript", "console.log(8*2)", "16"],
  ["Python", "print(10 - 3)", "7"],
  ["C", 'printf("%d", 6/2);', "3"],
  ["JavaScript", "console.log(5>3)", "true"],
  ["Python", "print(len('code'))", "4"],
  ["JavaScript", "console.log(Math.max(4,9))", "9"],
  ["Python", "print(sum([2,3,4]))", "9"],
  ["C", 'printf("%d",5%2);', "1"],
  ["JavaScript", "console.log([1,2,3].length)", "3"],
  ["C", 'printf("%d", 3*(4+1));', "15"]
];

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
  for (const [language, code, expected] of examples) {
    const result = await runExample(language, code);
    if (!result?.ok || (result.output || []).join("\n") !== expected) {
      throw new Error(`${language}: ${code}; получено ${JSON.stringify(result)}, ожидалось ${expected}`);
    }
  }
  console.log(`Sandbox smoke test: ${examples.length}/${examples.length} примеров пройдено.`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
