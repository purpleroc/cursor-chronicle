#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(rootDir, "shared", "chronicle-contract.json");
const dstPath = path.join(rootDir, "studio", "src", "shared", "chronicle-contract.json");

const checkOnly = process.argv.includes("--check");
const srcText = fs.readFileSync(srcPath, "utf8");

if (checkOnly) {
  const dstText = fs.existsSync(dstPath) ? fs.readFileSync(dstPath, "utf8") : "";
  if (dstText !== srcText) {
    console.error("Contract out of sync! Run `npm run sync:contract`.");
    process.exit(1);
  }
  console.log("Contract in sync.");
  process.exit(0);
}

fs.mkdirSync(path.dirname(dstPath), { recursive: true });
fs.writeFileSync(dstPath, srcText, "utf8");
console.log(`Synced contract → ${path.relative(rootDir, dstPath)}`);
