// Страница объявлена в manifest.sandbox.pages: у неё нет доступа к chrome.* API
// и прямого доступа к DOM основной страницы расширения.

function splitTopLevel(text) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (const char of text) {
    if (quote) {
      current += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if ("([{ ".includes(char) && char !== " ") depth++;
    if (")] }".replace(/ /g, "").includes(char)) depth--;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function translatePython(code) {
  return code.trim()
    .replace(/\bprint\s*\(/g, "console.log(")
    .replace(/\blen\s*\(/g, "__len(")
    .replace(/\bsum\s*\(/g, "__sum(")
    .replace(/\bTrue\b/g, "true")
    .replace(/\bFalse\b/g, "false")
    .replace(/\bNone\b/g, "null");
}

function replaceCPrintf(input) {
  let output = "";
  let cursor = 0;
  while (cursor < input.length) {
    const match = /\bprintf\s*\(/g;
    match.lastIndex = cursor;
    const found = match.exec(input);
    if (!found) {
      output += input.slice(cursor);
      break;
    }
    output += input.slice(cursor, found.index);
    const open = input.indexOf("(", found.index);
    let depth = 1;
    let quote = null;
    let escaped = false;
    let close = -1;
    for (let index = open + 1; index < input.length; index++) {
      const char = input[index];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === "\"" || char === "'") {
        quote = char;
        continue;
      }
      if (char === "(") depth++;
      if (char === ")") {
        depth--;
        if (depth === 0) { close = index; break; }
      }
    }
    if (close < 0) {
      output += input.slice(found.index);
      break;
    }
    const args = splitTopLevel(input.slice(open + 1, close));
    const format = args.shift();
    if (!format || !format.startsWith("\"")) {
      output += input.slice(found.index, close + 1);
    } else {
      output += `console.log(__cFormat(${format}, [${args.join(", ")}]))`;
    }
    cursor = close + 1;
    if (input[cursor] === ";") cursor++;
  }
  return output;
}

function translateC(code) {
  let result = code.replace(/^\s*#include\s*<[^>]+>\s*/gm, "").trim();
  result = result.replace(/int\s+main\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$/, "$1");
  result = result.replace(/\breturn\s+0\s*;/g, "");
  result = result.replace(/\bputs\s*\(\s*("(?:\\.|[^"])*")\s*\)\s*;?/g, "console.log($1)");
  result = replaceCPrintf(result);
  return result.trim().replace(/;\s*$/, "");
}

function translate(language, code) {
  if (language === "Python") return translatePython(code);
  if (language === "C") return translateC(code);
  return code;
}

function makeWorkerSource(compiledCode) {
  const safeSource = JSON.stringify(compiledCode);
  return `
    const sendResult = self.postMessage.bind(self);
    self.postMessage = undefined;
    self.fetch = undefined;
    self.XMLHttpRequest = undefined;
    self.WebSocket = undefined;
    self.EventSource = undefined;
    self.importScripts = undefined;
    self.Worker = undefined;
    self.SharedWorker = undefined;
    self.indexedDB = undefined;
    const output = [];
    function formatValue(value) {
      if (typeof value === "string") return value;
      if (Array.isArray(value)) return "[" + value.map(formatValue).join(", ") + "]";
      if (value === null) return "null";
      if (typeof value === "undefined") return "undefined";
      if (typeof value === "object") return JSON.stringify(value);
      return String(value);
    }
    const safeConsole = {
      log: (...args) => output.push(args.map(formatValue).join(" ")),
      error: (...args) => output.push(args.map(formatValue).join(" "))
    };
    const pyLen = (value) => value == null ? 0 : value.length;
    const pySum = (items) => items.reduce((total, item) => total + item, 0);
    const cFormat = (format, args) => {
      let index = 0;
      return format.replace(/%%|%[diufsc]/g, (token) => token === "%%" ? "%" : String(args[index++]));
    };
    try {
      const run = new Function("console", "__len", "__sum", "__cFormat", "\\"use strict\\";\\n" + ${safeSource});
      const returnValue = run(safeConsole, pyLen, pySum, cFormat);
      if (output.length === 0 && typeof returnValue !== "undefined") output.push(formatValue(returnValue));
      sendResult({ ok: true, output });
    } catch (error) {
      sendResult({ ok: false, error: String(error && error.message ? error.message : error) });
    }
  `;
}

function executeWithWorker(language, code, token) {
  let compiled;
  try {
    compiled = translate(language, code);
    if (!compiled.trim()) throw new Error("Код пустой.");
  } catch (error) {
    parent.postMessage({ token, result: { ok: false, error: error.message } }, "*");
    return;
  }

  const blob = new Blob([makeWorkerSource(compiled)], { type: "text/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl);
  let completed = false;
  const finish = (result) => {
    if (completed) return;
    completed = true;
    clearTimeout(watchdog);
    worker.terminate();
    URL.revokeObjectURL(blobUrl);
    parent.postMessage({ token, result }, "*");
  };
  const watchdog = setTimeout(() => {
    finish({ ok: false, error: "Превышено время выполнения (1,5 секунды)." });
  }, 1500);
  worker.onmessage = (event) => finish(event.data);
  worker.onerror = (event) => finish({ ok: false, error: event.message || "Ошибка выполнения кода." });
  worker.postMessage({});
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data?.type !== "run-user-code") return;
  const { token, language, code } = event.data;
  if (typeof token !== "string" || typeof code !== "string" || code.length > 2000) {
    window.parent.postMessage({ token, result: { ok: false, error: "Некорректный запрос или слишком длинный код." } }, "*");
    return;
  }
  if (!["JavaScript", "Python", "C"].includes(language)) {
    window.parent.postMessage({ token, result: { ok: false, error: "Неизвестный язык программирования." } }, "*");
    return;
  }
  executeWithWorker(language, code, token);
});

window.parent.postMessage({ type: "sandbox-ready" }, "*");
