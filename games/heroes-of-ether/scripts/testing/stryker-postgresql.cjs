"use strict";

const defaults = require("../../stryker.config.json");

module.exports = {
  ...defaults,
  mutate: ["src/server/persistence/postgresql-config.js:5-7"],
  commandRunner: {
    command: "node --test tests/unit/postgresql-state.test.js tests/unit/postgresql-config.test.js",
  },
  concurrency: 1,
  jsonReporter: { fileName: "reports/mutation/schema.json" },
};
