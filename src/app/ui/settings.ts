// Settings: the Anthropic API key the editor uses. Kept in the engine's memory for this launch; the desktop
// shell also keeps an encrypted copy so it's there next time.
import { api, desktop } from "./api.ts";
import { el, icon, toast } from "./dom.ts";

export type Info = { name: string; version: string; library: string; platform: string; apiKey: boolean };

export const loadInfo = () => api.get<Info>("/api/info");

export function settingsDialog(info: Info, onChange: (hasKey: boolean) => void): void {
  const input = el("input", { type: "password", placeholder: info.apiKey ? "A key is set. Paste a new one to replace it" : "sk-ant-…", autocomplete: "off", spellcheck: false, "aria-label": "Anthropic API key" });
  const close = () => {
    box.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  const save = async (key: string) => {
    try {
      await api.post("/api/key", { key });
      await desktop?.rememberKey(key);
      toast(key ? "Key saved" : "Key removed");
      onChange(!!key);
      close();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const box = el(
    "div",
    { class: "dialog-backdrop", onclick: (e: MouseEvent) => e.target === box && close() },
    el(
      "form",
      {
        class: "dialog narrow",
        role: "dialog",
        "aria-label": "Settings",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (input.value.trim()) void save(input.value.trim());
        },
      },
      el("h2", {}, "Settings"),
      el("label", { class: "field" }, el("span", {}, "Anthropic API key"), input),
      el(
        "p",
        { class: "muted small" },
        "The editor runs on your own Anthropic account, so what it costs is billed to you, and nothing goes through us. Make a key at console.anthropic.com. ",
        desktop ? "It's kept encrypted on this Mac." : "It's kept until you close Studio.",
      ),
      el(
        "div",
        { class: "row end" },
        info.apiKey ? el("button", { class: "ghost danger", type: "button", onclick: () => void save("") }, icon("trash"), "Remove key") : null,
        el("button", { class: "ghost", type: "button", onclick: close }, "Cancel"),
        el("button", { class: "primary", type: "submit" }, "Save"),
      ),
    ),
  );
  document.addEventListener("keydown", onKey);
  document.body.append(box);
  input.focus();
}
