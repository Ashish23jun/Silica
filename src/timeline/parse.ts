// timeline.tsx -> Timeline.
// The file is data written as JSX: one <Timeline> element and plain values only (numbers, strings,
// true/false, null, arrays, objects). No variables, calls or maths, so reading it never runs code.
import { parse as babelParse } from "@babel/parser";
import type { Expression, JSXAttribute, JSXElement, Node } from "@babel/types";
import {
  ATTRS,
  CHILDREN,
  ELEMENTS,
  ELEMENT_KIND,
  TimelineSchema,
  normalize,
  type ElementName,
  type Item,
  type Media,
  type Timeline,
  type Track,
} from "./model.ts";
import { closest, type Location, type Locations, type Problem } from "./problems.ts";

export type ParseResult =
  | { ok: true; timeline: Timeline; locations: Locations; problems: Problem[] }
  | { ok: false; locations: Locations; problems: Problem[] };

class ValueError extends Error {
  node: Node;
  fix: string | undefined;
  constructor(node: Node, message: string, fix?: string) {
    super(message);
    this.node = node;
    this.fix = fix;
  }
}

const PLAIN_VALUES = "only plain values are allowed: numbers, strings, true/false, null, [arrays] and {objects}";

export function parseTimeline(source: string): ParseResult {
  const locations: Locations = new Map();
  const problems: Problem[] = [];

  let program;
  try {
    program = babelParse(source, { sourceType: "module", plugins: ["jsx", "typescript"] }).program;
  } catch (e) {
    const err = e as Error & { loc?: { line: number; column: number } };
    return {
      ok: false,
      locations,
      problems: [
        {
          severity: "error",
          message: `syntax error: ${err.message.replace(/\s*\(\d+:\d+\)\s*$/, "")}`,
          ...(err.loc ? { line: err.loc.line, column: err.loc.column + 1 } : {}),
        },
      ],
    };
  }

  const at = (n: Node): Location => ({ line: n.loc?.start.line ?? 1, column: (n.loc?.start.column ?? 0) + 1 });
  const error = (n: Node, message: string, fix?: string): void => {
    problems.push({ severity: "error", message, ...at(n), ...(fix ? { fix } : {}) });
  };

  // ---- the root: exactly one <Timeline> ----
  let root: JSXElement | undefined;
  if (program.body.length === 1) {
    const s = program.body[0]!;
    const e = s.type === "ExpressionStatement" ? s.expression : s.type === "ExportDefaultDeclaration" ? s.declaration : undefined;
    if (e?.type === "JSXElement") root = e;
  }
  if (!root) {
    const where = program.body[program.body.length > 1 ? 1 : 0];
    problems.push({
      severity: "error",
      message: program.body.length === 0 ? "the file is empty: it needs a <Timeline> element" : "the file must hold one <Timeline> element and nothing else",
      ...(where ? at(where) : { line: 1, column: 1 }),
      fix: "wrap everything in a single <Timeline fps={30} width={1920} height={1080}> … </Timeline>",
    });
    return { ok: false, locations, problems };
  }

  // ---- values ----
  const value = (e: Expression | Node): unknown => {
    switch (e.type) {
      case "NumericLiteral":
        return e.value;
      case "StringLiteral":
        return e.value;
      case "BooleanLiteral":
        return e.value;
      case "NullLiteral":
        return null;
      case "TemplateLiteral":
        if (e.expressions.length) throw new ValueError(e, "${…} inside a string isn't allowed", "write the text out in full");
        return e.quasis.map((q) => q.value.cooked ?? q.value.raw).join("");
      case "UnaryExpression":
        if ((e.operator === "-" || e.operator === "+") && e.argument.type === "NumericLiteral")
          return e.operator === "-" ? -e.argument.value : e.argument.value;
        break;
      case "ArrayExpression":
        return e.elements.map((x) => {
          if (!x || x.type === "SpreadElement") throw new ValueError(x ?? e, "holes and ...spread aren't allowed in arrays");
          return value(x);
        });
      case "ObjectExpression": {
        const obj: Record<string, unknown> = {};
        for (const p of e.properties) {
          if (p.type !== "ObjectProperty" || p.computed)
            throw new ValueError(p, "objects may only hold plain key: value pairs", "no methods, ...spread or [computed] keys");
          const k = p.key;
          const key =
            k.type === "Identifier" ? k.name : k.type === "StringLiteral" ? k.value : k.type === "NumericLiteral" ? String(k.value) : undefined;
          if (key === undefined) throw new ValueError(k, "object keys must be names or strings");
          if (Object.hasOwn(obj, key)) throw new ValueError(k, `the key ${key} appears twice`);
          obj[key] = value(p.value);
        }
        return obj;
      }
      case "Identifier":
        throw new ValueError(e, `${e.name} is a name, not a value: ${PLAIN_VALUES}`, e.name === "undefined" ? "leave the attribute out instead" : `if you meant the text, write "${e.name}"`);
    }
    throw new ValueError(e, PLAIN_VALUES, "no variables, calls or maths: write the final value");
  };

  const attrValue = (a: JSXAttribute): unknown => {
    const v = a.value;
    if (v == null) return true; // <Track muted />
    if (v.type === "StringLiteral") return v.value;
    if (v.type === "JSXExpressionContainer") {
      if (v.expression.type === "JSXEmptyExpression") throw new ValueError(v, "an empty {} has no value");
      return value(v.expression);
    }
    throw new ValueError(v, "an attribute's value must be a \"string\" or a {value}");
  };

  // ---- elements ----
  const nameOf = (el: JSXElement): string | undefined => {
    const n = el.openingElement.name;
    if (n.type === "JSXIdentifier") return n.name;
    error(el, "use plain element names such as <Clip>");
    return undefined;
  };

  /** The element's name if it may appear here, else a problem. */
  const expect = (el: JSXElement, parent: ElementName): ElementName | undefined => {
    const name = nameOf(el);
    if (name === undefined) return undefined;
    const allowed = CHILDREN[parent];
    if (!(ELEMENTS as string[]).includes(name)) {
      const s = closest(name, ELEMENTS);
      error(el, `<${name}> isn't a timeline element`, s ? `did you mean <${s}>?` : `elements: ${ELEMENTS.map((e) => `<${e}>`).join(", ")}`);
      return undefined;
    }
    if (allowed === "text" || !allowed.includes(name as ElementName)) {
      const where = name === "Track" ? "<Timeline> or a <Nest>" : ELEMENT_KIND[name as ElementName] ? "a <Track>" : "<Timeline>";
      error(el, `<${name}> can't go inside <${parent}>`, `put it inside ${where}`);
      return undefined;
    }
    return name as ElementName;
  };

  const readAttrs = (el: JSXElement, name: ElementName): Record<string, unknown> | undefined => {
    const raw: Record<string, unknown> = {};
    const nodes = new Map<string, Node>();
    let bad = false;
    for (const a of el.openingElement.attributes) {
      if (a.type === "JSXSpreadAttribute") {
        error(a, "{...spread} attributes aren't allowed", "write each attribute out");
        bad = true;
        continue;
      }
      if (a.name.type !== "JSXIdentifier") {
        error(a, "attribute names can't have a namespace (a:b)");
        bad = true;
        continue;
      }
      const key = a.name.name;
      if (nodes.has(key)) {
        error(a, `${key} is set twice on <${name}>`, "keep one");
        bad = true;
        continue;
      }
      nodes.set(key, a);
      try {
        raw[key] = attrValue(a);
      } catch (e) {
        if (!(e instanceof ValueError)) throw e;
        error(e.node, `<${name}> ${key}: ${e.message}`, e.fix);
        bad = true;
      }
    }
    if (bad) return undefined;
    const schema = ATTRS[name];
    const keys = Object.keys(schema.shape);
    const r = schema.safeParse(raw);
    if (!r.success) {
      for (const issue of r.error.issues) {
        if (issue.code === "unrecognized_keys") {
          for (const k of issue.keys) {
            const s = closest(k, keys);
            error(nodes.get(k) ?? el, `<${name}> has no attribute ${k}`, s ? `did you mean ${s}?` : `<${name}> takes: ${keys.join(", ")}`);
          }
        } else {
          const key = String(issue.path[0] ?? "");
          if (key && raw[key] === undefined) error(el, `<${name}> needs ${key}`, `add ${key}={…}`);
          else error(nodes.get(key) ?? el, key ? `<${name}> ${key}: ${issue.message}` : `<${name}>: ${issue.message}`);
        }
      }
      return undefined;
    }
    const data = r.data as Record<string, unknown>;
    if (typeof data.id === "string" && !locations.has(data.id)) locations.set(data.id, at(el));
    return data;
  };

  const childElements = (el: JSXElement, name: ElementName): JSXElement[] => {
    const out: JSXElement[] = [];
    for (const c of el.children) {
      if (c.type === "JSXText") {
        if (c.value.trim()) error(c, `words can't go directly inside <${name}>`, name === "Track" ? "put them in a <Text> item" : undefined);
      } else if (c.type === "JSXExpressionContainer" && c.expression.type === "JSXEmptyExpression") {
        // {/* a comment */}
      } else if (c.type === "JSXElement") {
        out.push(c);
      } else {
        error(c, `only elements can go inside <${name}>`);
      }
    }
    return out;
  };

  const textOf = (el: JSXElement): string => {
    let s = "";
    for (const c of el.children) {
      if (c.type === "JSXText") s += cleanJsxText(c.value);
      else if (c.type === "JSXExpressionContainer") {
        const e = c.expression;
        if (e.type === "JSXEmptyExpression") continue;
        try {
          const v = value(e);
          if (typeof v !== "string") throw new ValueError(e, "only words can go inside <Text>", 'write {"…"} for text with special characters');
          s += v;
        } catch (err) {
          if (!(err instanceof ValueError)) throw err;
          error(err.node, `<Text>: ${err.message}`, err.fix);
        }
      } else error(c, "only words can go inside <Text>", "elements can't be nested in text");
    }
    return s;
  };

  const buildTrack = (el: JSXElement): Track | undefined => {
    const attrs = readAttrs(el, "Track");
    const items: Item[] = [];
    for (const c of childElements(el, "Track")) {
      const name = expect(c, "Track");
      if (!name) continue;
      const item = buildItem(c, name);
      if (item) items.push(item);
    }
    return attrs ? ({ ...attrs, items } as Track) : undefined;
  };

  const buildItem = (el: JSXElement, name: ElementName): Item | undefined => {
    const attrs = readAttrs(el, name);
    const kind = ELEMENT_KIND[name]!;
    if (kind === "nest") {
      const tracks: Track[] = [];
      for (const c of childElements(el, "Nest")) {
        if (!expect(c, "Nest")) continue;
        const t = buildTrack(c);
        if (t) tracks.push(t);
      }
      return attrs ? ({ kind, ...attrs, tracks } as Item) : undefined;
    }
    if (kind === "text") {
      const content = textOf(el);
      if (!content) error(el, "a <Text> needs words between its tags", "<Text …>Your words</Text>");
      return attrs && content ? ({ kind, ...attrs, content } as Item) : undefined;
    }
    for (const c of childElements(el, name)) error(c, `<${name}> can't hold other elements`);
    return attrs ? ({ kind, ...attrs } as Item) : undefined;
  };

  if (nameOf(root) !== "Timeline") {
    error(root, "the file must start with <Timeline>", "<Timeline fps={30} width={1920} height={1080}> … </Timeline>");
    return { ok: false, locations, problems };
  }
  const attrs = readAttrs(root, "Timeline");
  const media: Media[] = [];
  const tracks: Track[] = [];
  for (const c of childElements(root, "Timeline")) {
    const name = expect(c, "Timeline");
    if (name === "Media") {
      const m = readAttrs(c, "Media");
      for (const x of childElements(c, "Media")) error(x, "<Media> can't hold other elements");
      if (m) media.push(m as Media);
    } else if (name === "Track") {
      const t = buildTrack(c);
      if (t) tracks.push(t);
    }
  }
  if (problems.length || !attrs) return { ok: false, locations, problems };

  const shaped = TimelineSchema.safeParse({ ...attrs, media, tracks });
  if (!shaped.success)
    return {
      ok: false,
      locations,
      problems: shaped.error.issues.map((i) => ({ severity: "error", message: `${i.path.join(".")}: ${i.message}` })),
    };
  return { ok: true, timeline: normalize(shaped.data), locations, problems: [] };
}

/** JSX whitespace: lines are trimmed and joined with single spaces; blank lines vanish. */
function cleanJsxText(value: string): string {
  const lines = value.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  lines.forEach((line, i) => {
    if (/[^ \t]/.test(line)) lastNonEmpty = i;
  });
  let out = "";
  lines.forEach((line, i) => {
    let s = line.replace(/\t/g, " ");
    if (i !== 0) s = s.replace(/^ +/, "");
    if (i !== lines.length - 1) s = s.replace(/ +$/, "");
    if (s) out += i === lastNonEmpty ? s : `${s} `;
  });
  return out;
}
