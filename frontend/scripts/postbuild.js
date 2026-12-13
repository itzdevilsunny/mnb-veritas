const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const nextDir = path.join(root, ".next");
const aliasDir = path.join(root, "Next.js default");
const standaloneDir = path.join(nextDir, "standalone");

try {
  if (fs.existsSync(nextDir)) {
    // Copy static & public assets into Next.js standalone server bundle so local standalone serves full CSS/JS
    if (fs.existsSync(standaloneDir)) {
      const srcStatic = path.join(nextDir, "static");
      const dstStatic = path.join(standaloneDir, ".next", "static");
      if (fs.existsSync(srcStatic)) {
        fs.rmSync(dstStatic, { recursive: true, force: true });
        fs.cpSync(srcStatic, dstStatic, { recursive: true });
        console.log("==> Synced .next/static into .next/standalone/.next/static");
      }
      const srcPublic = path.join(root, "public");
      const dstPublic = path.join(standaloneDir, "public");
      if (fs.existsSync(srcPublic)) {
        fs.rmSync(dstPublic, { recursive: true, force: true });
        fs.cpSync(srcPublic, dstPublic, { recursive: true });
        console.log("==> Synced public into .next/standalone/public");
      }
    }

    try {
      fs.rmSync(aliasDir, { recursive: true, force: true });
    } catch {}

    try {
      const isWindows = process.platform === "win32";
      if (isWindows) {
        fs.symlinkSync(nextDir, aliasDir, "junction");
      } else {
        fs.symlinkSync(".next", aliasDir, "dir");
      }
      console.log("==> Created 'Next.js default' symlink -> .next");
    } catch (symlinkErr) {
      console.log("Symlink fallback to copy:", symlinkErr.message);
      fs.cpSync(nextDir, aliasDir, { recursive: true });
      console.log("==> Copied .next to 'Next.js default'");
    }
  }
} catch (err) {
  console.error("Postbuild error:", err.message);
}
