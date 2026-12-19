import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../../scripts/wxpush.mts", import.meta.url));

test("trailing --watch refreshes the browser without modifying the published HTML", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wxmp-preview-"));
  const env = { ...process.env, HOME: dir, WXMP_STATE_DIR: dir, PATH: dir + path.delimiter + process.env.PATH };
  const note = path.join(dir, "note.md");
  const out = path.join(dir, "run");
  const html = path.join(out, "article.html");
  let server;
  try {
    for (const opener of ["open", "xdg-open"]) {
      writeFileSync(path.join(dir, opener), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    writeFileSync(note, "# Before\n");
    execFileSync(process.execPath, [cli, "build", note, "--out", out], { env });
    const original = readFileSync(html, "utf8");
    server = spawn(process.execPath, [cli, "preview", note, "--out", out, "--port", "0", "--watch"],
      { env, stdio: ["ignore", "pipe", "inherit"] });
    const lines = createInterface({ input: server.stdout });
    const [ready] = await once(lines, "line", { signal: AbortSignal.timeout(10000) });
    expect(ready).toContain("watching");
    const url = ready.split(" ")[1];
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*\/$/);
    const connected = page.waitForResponse(url + "__reload", { timeout: 5000 });
    await page.goto(url);
    await connected;
    await expect(page.locator("h1")).toContainText("Before");
    expect(readFileSync(html, "utf8")).toBe(original);
    writeFileSync(html, "<h1>After</h1>");
    await expect(page.locator("h1")).toHaveText("After");
    expect(readFileSync(html, "utf8")).toBe("<h1>After</h1>");
  } finally {
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
