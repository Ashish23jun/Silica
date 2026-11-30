// Our JSX: graphics are written as components, `<div style={{...}}>…</div>`, and turned into a plain
// tree of nodes. No state, no effects: a graphic is a pure function of its props and the time, drawn
// fresh for every frame. The compositor turns trees into page elements (src/compositor/dom.ts); here,
// in Node, they can be printed as HTML for checks and tests.
//
// Files using JSX import { h, Fragment } from this module (tsconfig: jsxFactory h).

export type Style = Record<string, string | number | null | undefined>;
export type Child = VNode | string | number | boolean | null | undefined | Child[];
export type Props = Record<string, unknown> & { style?: Style; children?: Child };
export type Component<P = Props> = (props: P) => Child;
export type VNode = { type: string; props: Record<string, unknown>; children: Child[] };

/** <>…</>: its children, with no element of its own. */
export function Fragment(props: { children?: Child }): Child {
  return props.children ?? null;
}

export function h(type: string | Component<any>, props: Record<string, unknown> | null, ...children: Child[]): Child {
  if (typeof type === "function") return type({ ...(props ?? {}), children: children.length === 1 ? children[0] : children });
  return { type, props: props ?? {}, children };
}

/** Children flattened, with nothing-to-draw (null, false, true, undefined, "") left out. */
export function flatten(children: Child[], out: (VNode | string)[] = []): (VNode | string)[] {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === true || c === "") continue;
    if (Array.isArray(c)) flatten(c, out);
    else if (typeof c === "number") out.push(String(c));
    else if (typeof c === "string") out.push(c);
    else out.push(c);
  }
  return out;
}

// CSS properties whose numbers have no unit; every other number is pixels.
const UNITLESS = new Set([
  "opacity", "zIndex", "fontWeight", "lineHeight", "flex", "flexGrow", "flexShrink", "order", "scale",
  "fillOpacity", "strokeOpacity", "strokeMiterlimit", "aspectRatio", "zoom", "columnCount", "orphans", "widows",
]);

export const cssName = (k: string) => (k.startsWith("--") ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

/** A style value as CSS text: numbers get px unless the property has no unit. */
export function cssValue(k: string, v: string | number): string {
  return typeof v === "number" && !UNITLESS.has(k) && !k.startsWith("--") ? `${v}px` : String(v);
}

/** Attribute names as written in JSX, as the page needs them. */
export const attrName = (k: string) => (k === "className" ? "class" : k === "htmlFor" ? "for" : k);

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The tree as HTML text (for checks and tests; the page builds elements directly). */
export function toHtml(node: Child): string {
  return flatten([node])
    .map((n) => {
      if (typeof n === "string") return escape(n);
      const attrs = Object.entries(n.props)
        .filter(([k, v]) => k !== "children" && v !== undefined && v !== null && v !== false)
        .map(([k, v]) => {
          if (k === "style") {
            const css = Object.entries(v as Style)
              .filter(([, x]) => x !== undefined && x !== null)
              .map(([p, x]) => `${cssName(p)}:${cssValue(p, x as string | number)}`)
              .join(";");
            return ` style="${escape(css)}"`;
          }
          return ` ${attrName(k)}="${escape(String(v))}"`;
        })
        .join("");
      return `<${n.type}${attrs}>${toHtml(n.children)}</${n.type}>`;
    })
    .join("");
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    type Element = Child;
    interface ElementChildrenAttribute {
      children: unknown;
    }
    interface IntrinsicElements {
      [tag: string]: { style?: Style; children?: Child; [attr: string]: unknown };
    }
  }
}
