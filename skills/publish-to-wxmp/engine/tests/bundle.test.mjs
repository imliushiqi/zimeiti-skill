import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import { registerGeekBlack } from "../geek-black.theme.mjs";
import { patchEngine, stripPlantUML } from "../local-patches.mjs";

// Match the CLI's shim for bundled CJS dependencies (reading-time).
globalThis.require = createRequire(import.meta.url);
const { getStyleString, themeMap, themeOptions, initRenderer, renderMarkdown } = await import("../engine.mjs");

test("the generated geek-black theme matches its source and does not mutate default", () => {
  const original = JSON.stringify(themeMap.default);
  const themes = { default: structuredClone(themeMap.default) };
  const options = [];
  registerGeekBlack(themes, options);
  registerGeekBlack(themes, options);
  assert.deepEqual(themes["geek-black"], themeMap["geek-black"]);
  assert.equal(JSON.stringify(themes.default), original);
  assert.equal(options.length, 1);
  assert.deepEqual(options[0], themeOptions.find(option => option.value === "geek-black"));
});

test("CSS attribute serialization escapes quotes, ampersands and angle brackets", () => {
  assert.equal(getStyleString({ "font-family": '"A&B", "<test>", sans-serif' }),
    "font-family: &quot;A&amp;B&quot;, &quot;&lt;test&gt;&quot;, sans-serif");
  assert.equal(getStyleString(), "");
});

test("upstream drift fails closed instead of silently losing local patches", () => {
  assert.throws(() => patchEngine("upstream changed"), /engine patch expected one match/);
});

test("```plantuml stays a plain code block and the rendering core never fetches", () => {
  // Upstream's PlantUML extension turned ```plantuml into an <img> on www.plantuml.com and
  // fetched the SVG while parsing. The CLI is offline by contract, so local-patches.mjs strips it.
  const source = fs.readFileSync(new URL("../engine.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /plantuml/i);
  assert.doesNotMatch(source, /\bfetch\(/);
  assert.throws(() => stripPlantUML(source), /expected one match/, "already stripped: nothing left to remove");

  const renderer = initRenderer({
    theme: themeMap.default, fonts: "sans-serif", size: "15px", isUseIndent: false, isUseJustify: true,
    legend: "alt-title", countStatus: false, citeStatus: true, isMacCodeBlock: true, isShowLineNumber: false,
  });
  const { html } = renderMarkdown("```plantuml\n@startuml\nAlice -> Bob\n@enduml\n```\n", renderer);
  assert.match(html, /<pre\b/);
  assert.match(html, /language-plantuml/);
  assert.match(html, /@startuml/, "the fenced source is kept verbatim");
  assert.doesNotMatch(html, /<img\b/);
});

test("stripPlantUML removes upstream's module, registration and export, and refuses a reshaped module", () => {
  const functions = ["encode6bit", "append3bytes", "encode64", "performDeflate", "encodePlantUML", "generatePlantUMLUrl",
    "renderPlantUMLDiagram", "fetchSvgContent", "createPlantUMLHTML", "markedPlantUML"];
  const module = ["// node_modules/md/packages/core/src/extensions/plantuml.ts", ...functions.map(name => `function ${name}() {}`), "", ""].join("\n");
  const nextModule = "// node_modules/md/packages/core/src/extensions/ruby.ts\nfunction markedRuby() {}\n";
  const exports = "export {\n  markedFootnotes,\n  markedPlantUML,\n  markedRuby,\n};\n";
  const uses = (instance, withPlantUML) =>
    `  ${instance}.use(markedFootnotes());\n`
    + (withPlantUML ? `  ${instance}.use(markedPlantUML({\n    inlineSvg: true\n    // 启用SVG内嵌，适用于微信公众号\n  }));\n` : "")
    + `  ${instance}.use(markedRuby());\n`;

  // esbuild names the marked instance per version (x, P, ...): the patch must not depend on it.
  for (const instance of ["x", "P"]) {
    assert.equal(stripPlantUML(module + nextModule + uses(instance, true) + exports),
      nextModule + uses(instance, false) + exports.replace("  markedPlantUML,\n", ""));
  }
  const reshaped = module.replace("function encode6bit() {}", "function encode6bit() {}\nfunction extra() {}");
  assert.throws(() => stripPlantUML(reshaped + nextModule), /changed shape/);
  assert.throws(() => stripPlantUML(nextModule), /expected one match/);
  assert.throws(() => stripPlantUML(module + nextModule + uses("x", true) + uses("P", true) + exports), /registration \(2 found\)/);
});
