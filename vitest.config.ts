import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // set-up hooks make media with ffmpeg and start Chrome; with every test file running at once that
    // can pass the 10 s default
    hookTimeout: 30_000,
  },
});
