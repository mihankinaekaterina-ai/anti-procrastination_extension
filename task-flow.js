
"use strict";

// Управление переходом к следующему заданию
(function attachTaskFlow(root) {

  function getNextTaskIndex(currentIndex, taskCount) {
    if (!Number.isInteger(taskCount) || taskCount <= 0) {
      return -1;
    }

    if (!Number.isInteger(currentIndex) || currentIndex < 0) {
      return 0;
    }

    // Переходим к следующему заданию.
    // После последнего возвращаемся к первому.
    return (currentIndex + 1) % taskCount;
  }

  const api = Object.freeze({
    getNextTaskIndex
  });

  root.TaskFlow = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

})(globalThis);
