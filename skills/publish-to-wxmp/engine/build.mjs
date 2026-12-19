#!/usr/bin/env node
// Maintainer only. The SkillHub package includes the read-only verifier instead.
import fs from "node:fs";
import path from "node:path";
import { rebuild } from "./rebuild.mjs";

if (process.argv.length !== 2) throw new Error("build.mjs takes no arguments");
for (const [name, bytes] of Object.entries(rebuild("text"))) {
  fs.writeFileSync(path.join(import.meta.dirname, name), bytes);
}
