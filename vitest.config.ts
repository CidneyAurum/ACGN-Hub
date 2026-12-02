import { mergeConfig } from "vite";
import { defineConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default defineConfig((env) => mergeConfig(viteConfig(env), {
  test: { include: ["src/tests/**/*.test.ts"], maxWorkers: 2 },
}));
