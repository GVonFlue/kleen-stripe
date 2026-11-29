#!/usr/bin/env node
/**
 * No copy in JSX. Fails on any visitor-readable string typed into a component.
 *
 * Why this exists: the client self-edit portal can only change what is in the
 * content file. A string typed into JSX is a line the client sees on their own
 * site and can never edit, and grep for `>text<` misses most of them (strings in
 * `{"..."}`, template literals like `Step 0${i}`, alt and aria-label values). This
 * parses every .tsx file and checks the actual JSX tree instead.
 *
 * Flags:
 *   - JSX text with a word in it
 *   - a string or template literal rendered directly as a JSX child
 *   - a literal alt / aria-label / title / placeholder / label attribute
 *
 * A string that is genuinely not copy (a CSS value, a data attribute) never hits
 * these rules. If one ever must stay, put `copy-scan: allow <reason>` in a comment
 * on the same line, so the reason is reviewed with the code.
 *
 * Usage: node scripts/copy-scan.mjs [dir ...]   (default: app components)
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parse } = require("next/dist/compiled/babel/parser");

const ROOT = new URL("..", import.meta.url).pathname;
const COPY_ATTRS = new Set(["alt", "aria-label", "title", "placeholder", "label", "aria-description"]);
const WORD = /[A-Za-z]{2,}/;

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

function templateText(node) {
  return node.quasis.map((q) => q.value.cooked ?? "").join(" ");
}

/** Walks the Babel AST without @babel/traverse, tracking the parent. */
function walk(node, parent, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end" || key === "leadingComments" || key === "trailingComments") continue;
    const v = node[key];
    if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && walk(c, node, visit));
    else if (v && typeof v.type === "string") walk(v, node, visit);
  }
}

export function scanSource(src, file = "<inline>") {
  const ast = parse(src, { sourceType: "module", plugins: ["jsx", "typescript"] });
  const lines = src.split("\n");
  const hits = [];
  const allowed = (line) => /copy-scan:\s*allow\s+\S/.test(lines[line - 1] ?? "");
  const hit = (node, text, why) => {
    const line = node.loc.start.line;
    if (!allowed(line)) hits.push({ file, line, why, text: text.trim().slice(0, 80) });
  };

  walk(ast.program, null, (node, parent) => {
    if (node.type === "JSXText" && WORD.test(node.value)) hit(node, node.value, "JSX text");

    if (node.type === "JSXExpressionContainer" && parent && (parent.type === "JSXElement" || parent.type === "JSXFragment")) {
      const e = node.expression;
      if (e.type === "StringLiteral" && WORD.test(e.value)) hit(node, e.value, "string rendered as a child");
      if (e.type === "TemplateLiteral" && WORD.test(templateText(e))) hit(node, templateText(e), "template rendered as a child");
    }

    if (node.type === "JSXAttribute" && node.name && COPY_ATTRS.has(node.name.name)) {
      const v = node.value;
      if (!v) return;
      if (v.type === "StringLiteral" && WORD.test(v.value)) hit(node, v.value, `literal ${node.name.name}`);
      if (v.type === "JSXExpressionContainer") {
        const e = v.expression;
        if (e.type === "StringLiteral" && WORD.test(e.value)) hit(node, e.value, `literal ${node.name.name}`);
        if (e.type === "TemplateLiteral" && WORD.test(templateText(e))) hit(node, templateText(e), `literal ${node.name.name}`);
      }
    }
  });
  return hits;
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isMain) {
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ["app", "components"];
  const all = dirs.flatMap((d) => files(join(ROOT, d))).flatMap((f) => scanSource(readFileSync(f, "utf8"), relative(ROOT, f)));
  if (all.length) {
    console.error(`copy-scan: ${all.length} visitor-readable string(s) typed into JSX. Move each into the content file.\n`);
    for (const h of all) console.error(`  ${h.file}:${h.line}  ${h.why}: "${h.text}"`);
    process.exit(1);
  }
  console.log("copy-scan: no copy in JSX.");
}
