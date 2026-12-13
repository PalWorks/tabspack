// SPDX-License-Identifier: AGPL-3.0-only
/**
 * PRIVACY.md as plain text, for store forms that take the policy as text and
 * render no Markdown. AMO is one: pasted as Markdown, its tables arrive as
 * runs of words with no columns, measured on the 1.1.0 listing, 2026-09-28.
 *
 *   node scripts/privacy-plain.mjs   writes dist/artifacts/privacy-plain.txt
 *
 * Headings become underlined lines, tables become one bullet per row with each
 * column named, and links keep their address in brackets. PRIVACY.md stays the
 * one source: this is regenerated, never edited.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist", "artifacts", "privacy-plain.txt");

const inline = (text) =>
  text
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => (/^https?:/.test(url) ? `${label} (${url})` : label))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();

const cells = (line) => line.replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell));

const lines = (await readFile(path.join(root, "PRIVACY.md"), "utf8")).split("\n");
const result = [];
for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index] ?? "";
  const heading = /^(#{1,3})\s+(.*)$/.exec(line);
  if (heading) {
    const text = inline(heading[2] ?? "");
    result.push(text, (heading[1] === "#" ? "=" : "-").repeat(text.length));
    continue;
  }
  if (line.startsWith("|")) {
    const header = cells(line);
    index += 1; // the |---| separator
    while ((lines[index + 1] ?? "").startsWith("|")) {
      index += 1;
      const row = cells(lines[index] ?? "");
      if (row.length === 2) {
        result.push(`• ${row[0] ? `${row[0]}: ` : ""}${row[1]}`);
      } else {
        result.push(`• ${row[0] || header[0]}`);
        for (let column = 1; column < row.length; column += 1) result.push(`  ${header[column]}: ${row[column]}`);
      }
    }
    continue;
  }
  result.push(line.startsWith("- ") ? `• ${inline(line.slice(2))}` : inline(line));
}

await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, `${result.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`);
console.log(`privacy-plain: ${path.relative(root, out)}`);
