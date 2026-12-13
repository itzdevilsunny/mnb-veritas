const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const standaloneServer = path.join(root, ".next", "standalone", "server.js");

const env = {
  ...process.env,
  PORT: process.env.PORT || "3000",
  HOSTNAME: process.env.HOSTNAME || "0.0.0.0",
};

if (fs.existsSync(standaloneServer)) {
  const child = spawn(process.execPath, [standaloneServer], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  const nextBin = require.resolve("next/dist/bin/next", { paths: [root] });
  const child = spawn(process.execPath, [nextBin, "start"], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}
