// Turn a graphic's tree (src/graphics/jsx.ts) into page elements. Graphics are redrawn from scratch
// for every frame: they're small, and a fresh build can't carry anything over from another moment.
import { attrName, cssName, cssValue, flatten, type Child, type Style, type VNode } from "../graphics/jsx.ts";

const SVG = "http://www.w3.org/2000/svg";

function build(node: VNode | string, svg: boolean): Node {
  if (typeof node === "string") return document.createTextNode(node);
  const inSvg = svg || node.type === "svg";
  const el = inSvg ? document.createElementNS(SVG, node.type) : document.createElement(node.type);
  for (const [k, v] of Object.entries(node.props)) {
    if (k === "children" || v === undefined || v === null || v === false) continue;
    if (k === "style") {
      const style = (el as HTMLElement | SVGElement).style;
      for (const [p, x] of Object.entries(v as Style)) if (x !== undefined && x !== null && x !== "") style.setProperty(cssName(p), cssValue(p, x));
      continue;
    }
    el.setAttribute(attrName(k), v === true ? "" : String(v));
  }
  for (const c of flatten(node.children)) el.append(build(c, inSvg && node.type !== "foreignObject"));
  return el;
}

/** Replace what's inside `into` with the tree. */
export function render(tree: Child, into: Element): void {
  into.replaceChildren(...flatten([tree]).map((n) => build(n, false)));
}
