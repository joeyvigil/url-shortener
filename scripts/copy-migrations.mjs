// tsc only emits .js, so copy each module's .sql migrations into dist/ as well.
import { cpSync } from "node:fs";

cpSync("src/modules", "dist/modules", {
  recursive: true,
  filter: (src) => !src.endsWith(".ts"),
});
