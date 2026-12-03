const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const bank = JSON.parse(fs.readFileSync(path.join(root, "task-bank.json"), "utf8"));

assert.strictEqual(manifest.manifest_version, 3, "Должен использоваться Manifest V3");
const blockedHtml = fs.readFileSync(path.join(root, "blocked.html"), "utf8");
assert(blockedHtml.indexOf('code-validation.js') < blockedHtml.indexOf('blocked.js'), "code-validation.js должен загружаться до blocked.js");
assert(fs.existsSync(path.join(root, "code-validation.js")), "Нет модуля проверки ожидаемого вывода");

assert(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
assert(manifest.permissions.includes("alarms"));
assert(manifest.optional_host_permissions.includes("*://*/*"));
assert(manifest.sandbox.pages.includes("sandbox.html"));
assert(typeof manifest.content_security_policy?.sandbox === "string", "Для sandbox-страницы должна быть указана content_security_policy.sandbox");
assert(manifest.content_security_policy.sandbox.includes("sandbox allow-scripts"), "Sandbox CSP должна разрешать выполнение скриптов");

const sections = ["read", "solve", "code"];
const levels = ["easy", "medium", "hard"];
const languages = new Set(["JavaScript", "Python", "C"]);
let total = 0;

for (const section of sections) {
  assert(bank[section], `Нет раздела ${section}`);
  for (const level of levels) {
    const tasks = bank[section].levels[level];
    assert(Array.isArray(tasks), `Нет массива ${section}/${level}`);
    assert.strictEqual(tasks.length, 5, `В ${section}/${level} должно быть 5 заданий`);
    total += tasks.length;
    for (const task of tasks) {
      assert(languages.has(task.language), `Неизвестный язык: ${task.language}`);
      assert(task.title && task.description, "У задания должны быть название и описание");
      if (section === "read") {
        assert(/^https:\/\//.test(task.link), `У задания чтения нет HTTPS-ссылки: ${task.title}`);
        assert(task.question && Array.isArray(task.answers) && task.answers.length === 3);
        assert(task.answers.includes(task.correct), `Неверный ключ ответа: ${task.title}`);
        assert(task.readSeconds >= 30 && task.readSeconds <= 45, `Время чтения вне 30–45 секунд: ${task.title}`);
      } else if (section === "solve") {
        assert(task.question && Array.isArray(task.answers) && task.answers.length === 3);
        assert(task.answers.includes(task.correct), `Неверный ключ ответа: ${task.title}`);
      } else {
        assert(Array.isArray(task.testCases) && task.testCases.length >= 1);
        assert(Object.prototype.hasOwnProperty.call(task.testCases[0], "expectedOutput"));
      }
    }
  }
}
assert.strictEqual(total, 45, "Всего должно быть 45 заданий");

console.log("Проверка пройдена: 45 заданий, 3 раздела, 3 уровня сложности.");
console.log("Валидация Manifest V3, разрешений, sandbox и структуры тестов пройдена.");
