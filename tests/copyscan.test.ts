import { test } from "node:test";
import assert from "node:assert/strict";
import { scanSource } from "../scripts/copy-scan.mjs";

test("copy-scan flags every way copy gets typed into JSX", () => {
  const src = `
    export default function X({ n }) {
      return (
        <div aria-label="Primary nav">
          <p>Start here</p>
          {"Open ›"}
          {\`Step 0\${n}\`}
          <img alt="A lot at dusk" />
        </div>
      );
    }`;
  const hits = scanSource(src);
  assert.deepEqual(hits.map((h: any) => h.why).sort(), ["JSX text", "literal alt", "literal aria-label", "string rendered as a child", "template rendered as a child"]);
});

test("copy-scan passes content-driven JSX and allows a reviewed exception", () => {
  const src = `
    export default function X({ c, n }) {
      return (
        <div aria-label={c.label} className="ks-label mt-2">
          <p>{c.heading}</p>
          {\`\${c.prefix} 0\${n}\`}
          {" "}
          <span>{"→"}</span>
          <b title="Internal ID">{c.id}</b> {/* copy-scan: allow never rendered to visitors */}
          <i title="Unreviewed">{c.id}</i>
        </div>
      );
    }`;
  const hits = scanSource(src);
  assert.equal(hits.length, 1, JSON.stringify(hits));
  assert.equal(hits[0].why, "literal title");
});
