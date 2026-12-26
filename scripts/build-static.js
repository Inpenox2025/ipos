const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "public");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const staticFiles = [
  "index.html",
  "landing.css",
  "landing.js",
  "menu.html",
  "qr-menu.js",
  "card.html",
  "card.js",
  "track.html",
  "track.js",
  "robots.txt",
  "sitemap.xml",
  "site.webmanifest",
  "sw.js",
  "version.json"
];

for (const file of staticFiles) {
  const src = path.join(rootDir, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(outDir, file));
  }
}

for (const dir of ["admin", "assets"]) {
  const srcDir = path.join(rootDir, dir);
  if (fs.existsSync(srcDir)) {
    fs.cpSync(srcDir, path.join(outDir, dir), { recursive: true });
  }
}

console.log("[BUILD] Static assets copied to ./public successfully.");
