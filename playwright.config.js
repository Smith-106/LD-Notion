"use strict";

const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
    testDir: "./tests/e2e",
    testMatch: "**/*.spec.js",
    timeout: 60000,
    expect: { timeout: 10000 },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [["list"]],
    use: {
        headless: true,
        viewport: { width: 1280, height: 800 },
    },
});
