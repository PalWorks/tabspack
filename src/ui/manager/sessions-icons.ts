// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Sessions page's stroke icons, inline SVG built as nodes: no icon font,
 * no remote image, no markup string (DESIGN section 1, rule 8). Decorative by
 * default; a button that holds one carries its own accessible name.
 */
const SVG_NS = "http://www.w3.org/2000/svg";

export const STROKE = {
  chevron: "M9 6l6 6-6 6",
  open: "M14 4h6v6 M20 4l-9 9 M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  save: "M6 3h12v18l-6-4-6 4z",
  exportDown: "M12 4v11 M7 10l5 5 5-5 M5 20h14",
  importUp: "M12 15V4 M7 9l5-5 5 5 M5 20h14",
  copyTo: "M9 9h11v11H9z M5 15H4V4h11v1",
  duplicates: "M8 8h11v11H8z M5 16V5h11",
  combine: "M6 4v5a5 5 0 0 0 5 5h7 M18 4v5 M15 11l3 3-3 3",
  close: "M6 6l12 12 M18 6L6 18",
  moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
  computer: "M3 4h18v12H3z M8 20h8 M12 16v4",
  sessions: "M3 5h18v14H3z M3 9h18",
  settings: "M4 7h10 M18 7h2 M4 17h4 M12 17h8 M16 5v4 M10 15v4",
  support: "M4 5h16v11H10l-6 4z",
  about: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 11v5 M12 8h.01",
  check: "M5 12.5l4.5 4.5L19 7",
  alert: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 7.5v5.5 M12 16.5h.01",
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 11v5 M12 8h.01",
  pen: "M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16z M13.5 6.5l4 4",
  bin: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
  paperclip: "M21 12l-8.5 8.5a5 5 0 0 1-7-7L14 5a3.3 3.3 0 0 1 4.7 4.7L10.2 18a1.7 1.7 0 0 1-2.4-2.4L15.5 8",
  play: "M8 5v14l11-7z",
} as const;

export type StrokeName = keyof typeof STROKE;

export function stroke(name: StrokeName, size = 18, width = 2): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [attribute, value] of Object.entries({
    width: String(size),
    height: String(size),
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": String(width),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  })) {
    svg.setAttribute(attribute, value);
  }
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", STROKE[name]);
  svg.appendChild(path);
  return svg;
}

/** The More button's three dots, filled rather than stroked. */
export function dots(size = 18): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  for (const cx of [5, 12, 19]) {
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "1.8");
    svg.appendChild(circle);
  }
  return svg;
}

/**
 * The System theme's icon: a half filled circle, not a monitor, because a
 * monitor on this page means a computer (plan, lane 1 item 1).
 */
export function halfCircle(size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("aria-hidden", "true");
  const ring = document.createElementNS(SVG_NS, "circle");
  ring.setAttribute("cx", "12");
  ring.setAttribute("cy", "12");
  ring.setAttribute("r", "8.5");
  const half = document.createElementNS(SVG_NS, "path");
  half.setAttribute("d", "M12 3.5a8.5 8.5 0 0 1 0 17z");
  half.setAttribute("fill", "currentColor");
  half.setAttribute("stroke", "none");
  svg.append(ring, half);
  return svg;
}
