// Lets Node run our .tsx files (graphics templates): JSX is turned into h() calls with esbuild as each
// file loads. Plain .ts runs natively. Registered before anything else by bin/studio (--import).
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

registerHooks({
  load(url, context, next) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return next(url, context);
    const file = fileURLToPath(url);
    const { code } = transformSync(fs.readFileSync(file, "utf8"), {
      loader: "tsx",
      format: "esm",
      jsx: "transform",
      jsxFactory: "h",
      jsxFragment: "Fragment",
      sourcefile: file,
      sourcemap: "inline",
      target: "node24",
    });
    return { format: "module", source: code, shortCircuit: true };
  },
});
