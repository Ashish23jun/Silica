// The first screen: your projects, and a new one.
import { api, type ProjectListing } from "./api.ts";
import { ago, el, icon, timecode, toast } from "./dom.ts";
import { loadInfo, settingsDialog, type Info } from "./settings.ts";

const SHAPES = [
  { label: "Landscape 16:9", width: 1920, height: 1080 },
  { label: "Vertical 9:16", width: 1080, height: 1920 },
  { label: "Square 1:1", width: 1080, height: 1080 },
];

const shapeName = (w: number, h: number) => (w > h ? "landscape" : w < h ? "vertical" : "square");

export function projectsScreen(): HTMLElement {
  const list = el("div", { class: "project-grid" }, el("p", { class: "muted" }, "Loading…"));
  const name = el("input", { type: "text", placeholder: "Project name", "aria-label": "Project name", required: true, maxLength: 80 });
  const shape = el("select", { "aria-label": "Shape" }, ...SHAPES.map((s, i) => el("option", { value: String(i) }, s.label)));
  const create = async (e: Event) => {
    e.preventDefault();
    const n = name.value.trim();
    if (!n) return name.focus();
    const s = SHAPES[Number(shape.value)]!;
    try {
      const r = await api.post<{ id: string }>("/api/projects", { name: n, width: s.width, height: s.height });
      location.hash = `#/p/${r.id}`;
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  };
  const load = async () => {
    try {
      const projects = await api.get<ProjectListing[]>("/api/projects");
      list.replaceChildren(
        ...(projects.length
          ? projects.map((p) =>
              el(
                "a",
                { class: "project-card", href: `#/p/${p.id}` },
                el("div", { class: `shape ${shapeName(p.width, p.height)}` }, el("span", {}, p.duration ? timecode(p.duration).replace(/\.\d$/, "") : "empty")),
                el("div", { class: "project-card-name" }, p.name),
                el("div", { class: "muted small" }, `${p.width}×${p.height} · rev ${p.rev} · ${ago(p.updatedAt)}`),
              ),
            )
          : [el("p", { class: "empty" }, "No projects yet. Name one above to start.")]),
      );
    } catch (err) {
      list.replaceChildren(el("p", { class: "error" }, err instanceof Error ? err.message : String(err)));
    }
  };
  // the editor needs an API key: say so here, where you start, rather than when a message fails
  let info: Info | undefined;
  const banner = el("div", { class: "banner", hidden: true });
  const settings = () => info && settingsDialog(info, (apiKey) => ((info = { ...info!, apiKey }), showBanner()));
  const showBanner = () => {
    banner.hidden = !info || info.apiKey;
    banner.replaceChildren(el("span", {}, "To use the editor chat, add your Anthropic API key. Everything else works without it."), el("button", { class: "primary small", onclick: settings }, "Add key"));
  };
  void loadInfo().then((i) => ((info = i), showBanner()), () => {});
  void load();
  setTimeout(() => name.focus(), 0);
  return el(
    "div",
    { class: "projects" },
    el("header", { class: "projects-head" }, el("div", { class: "brand" }, icon("film"), "Studio"), el("span", { class: "spacer" }), el("button", { class: "ghost", onclick: settings }, icon("gear"), "Settings")),
    el(
      "main",
      { class: "projects-main" },
      banner,
      el("form", { class: "new-project", onsubmit: create }, el("h2", {}, "New project"), el("div", { class: "row" }, name, shape, el("button", { class: "primary", type: "submit" }, icon("plus"), "Create"))),
      el("h2", {}, "Projects"),
      list,
    ),
  );
}
