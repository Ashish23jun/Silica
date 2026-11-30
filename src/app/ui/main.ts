// The app's page: #/ is the project list, #/p/<id> edits a project.
import { Editor } from "./editor.ts";
import { projectsScreen } from "./projects.ts";

const app = document.getElementById("app")!;
let editor: Editor | undefined;

function route(): void {
  editor?.destroy();
  editor = undefined;
  const m = /^#\/p\/([a-z0-9-]+)$/.exec(location.hash);
  if (m) {
    editor = new Editor(m[1]!);
    app.replaceChildren(editor.root);
  } else {
    document.title = "Studio";
    app.replaceChildren(projectsScreen());
  }
}

window.addEventListener("hashchange", route);
route();
