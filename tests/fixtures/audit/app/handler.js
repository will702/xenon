const { exec } = require("node:child_process");
// Runs one shell command with the folder the request names.
exports.run = (req) => exec("ls " + req.query.dir);
exports.greet = (name) => "hello " + name;
