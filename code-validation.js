// Общая проверка результата выполнения кода.
// Ожидаемые ответы в task-bank.json хранятся внутри testCases[].expectedOutput.
(function attachTaskCodeValidation(root) {
  function normalizeOutput(value) {
    return String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  }

  function getExpectedOutputs(task) {
    if (!task || typeof task !== "object") return [];

    const testCases = Array.isArray(task.testCases) ? task.testCases : [];
    const outputs = testCases
      .filter((testCase) => testCase && Object.prototype.hasOwnProperty.call(testCase, "expectedOutput"))
      .map((testCase) => normalizeOutput(testCase.expectedOutput));

    // Совместимость со старой формой заданий, если она встретится в будущем.
    if (outputs.length === 0 && Object.prototype.hasOwnProperty.call(task, "expectedOutput")) {
      outputs.push(normalizeOutput(task.expectedOutput));
    }

    return [...new Set(outputs)];
  }

  function matchesExpectedOutput(actualOutput, expectedOutputs) {
    const actual = normalizeOutput(actualOutput);
    return Array.isArray(expectedOutputs) && expectedOutputs.some((expected) => actual === normalizeOutput(expected));
  }

  const api = Object.freeze({ normalizeOutput, getExpectedOutputs, matchesExpectedOutput });
  root.TaskCodeValidation = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
