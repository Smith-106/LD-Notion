"use strict";

// 向后兼容转发壳：真源已迁至 src/security/guarded-write.js，消除 export → ai 跨层耦合。
module.exports = require("../security/guarded-write");
