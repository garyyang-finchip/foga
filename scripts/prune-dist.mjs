// After `tsc` (npm run build): remove what dist/ holds for a module src/ no longer has. tsc writes over what it compiles
// and leaves the rest, so a module taken out of the program would live on in dist/ as a stale compiled file, and the
// published package (which carries dist/) would carry it. Only a compiled file whose source is gone is removed; dist/
// stays in place the whole time, so a node running from it is not left without its files during a build.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const src = join(root, "src");

function prune(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      prune(path);
      if (!readdirSync(path).length) rmSync(path, { recursive: true, force: true });
      continue;
    }
    const compiled = /^(.*?)(\.js|\.js\.map|\.d\.ts|\.d\.ts\.map)$/.exec(relative(dist, path));
    if (!compiled || existsSync(join(src, `${compiled[1]}.ts`))) continue;
    rmSync(path, { force: true });
    console.error(`foga: removed ${relative(root, path)} (its source is gone)`);
  }
}

if (existsSync(dist) && existsSync(src)) prune(dist);
