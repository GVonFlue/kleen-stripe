/**
 * Runs the site's own schema and doctrine audit over a proposed save, and turns
 * the results into plain-language messages pinned to the field that caused them.
 *
 * The schema is the same one the build parses with (portal/site.ts binds it), so
 * a save the portal accepts is a file the next build accepts. A save that fails
 * here writes nothing.
 */
import { buildFields, type Concrete, type PortalConfig } from "./core";

export type Issue = { fieldId: string | null; message: string };

export type SiteRules = {
  /** Zod safeParse over the whole content file. */
  safeParse: (raw: unknown) => { success: true; data: any } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  /** The doctrine audit in draft mode. Messages start with "<path>: ". */
  audit: (parsed: any) => string[];
};

/** The path string auditContent's tree walk prints, e.g. content.pages./.blocks[0].heading */
export function auditPath(p: Concrete): string {
  return "content" + p.map((k) => (typeof k === "number" ? `[${k}]` : `.${k}`)).join("");
}

export function friendly(message: string): string {
  const m = message;
  if (/em-dash|en-dash/i.test(m)) return "Use a comma or a period instead of a long dash.";
  const banned = m.match(/banned word "([^"]+)"/i);
  if (banned) return `"${banned[1]}" is on this site's list of words to avoid, because a customer cannot check it. Say what makes it true instead.`;
  if (/^Banned word/i.test(m)) return "That line uses a word on this site's list of words to avoid, because a customer cannot check it. Say what makes it true instead.";
  if (/placeholder/i.test(m)) return "That looks like placeholder text. Write the real line.";
  const booking = m.match(/says "([^"]+)" with no endpoints\.booking_url/);
  if (booking) return `This site has no online calendar, so it cannot say "${booking[1]}". Say what happens next instead.`;
  if (/mechanism, not the outcome/i.test(m)) return 'A button should say what the visitor gets, like "Get a quote", not "Submit" or "Learn more".';
  const max = m.match(/<=\s*(\d+)\s*character/i) ?? m.match(/at most (\d+) character/i);
  if (max) return `Keep this under ${max[1]} characters.`;
  if (/is hidden, so this slot would render empty/.test(m)) return "That photo is hidden, but a spot on the site still uses it. Pick another photo for that spot first.";
  if (/Duplicate title/i.test(m)) return "Two pages now have the same title. Each page needs its own.";
  if (/Duplicate meta description/i.test(m)) return "Two pages now have the same search description. Each page needs its own.";
  return m;
}

export function validateSave(next: unknown, cfg: PortalConfig, rules: SiteRules): Issue[] {
  const ids = new Map<string, string>();
  for (const f of buildFields(next, cfg)) ids.set(auditPath(f.path), f.id);
  const byJson = new Set([...ids.values()]);

  const parsed = rules.safeParse(next);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => {
      const path = i.path.map((k) => (typeof k === "symbol" ? String(k) : k)) as Concrete;
      // Walk up until a field matches, so an issue on a nested key still lands somewhere visible.
      for (let n = path.length; n > 0; n--) {
        const id = JSON.stringify(path.slice(0, n));
        if (byJson.has(id)) return { fieldId: id, message: friendly(i.message) };
      }
      return { fieldId: null, message: `${path.join(" › ") || "Content"}: ${friendly(i.message)}` };
    });
  }

  return rules.audit(parsed.data).map((e) => {
    const sep = e.indexOf(": ");
    const where = sep > 0 ? e.slice(0, sep) : "";
    const what = sep > 0 ? e.slice(sep + 2) : e;
    const id = ids.get(where) ?? null;
    return { fieldId: id, message: id ? friendly(what) : friendly(e) };
  });
}
