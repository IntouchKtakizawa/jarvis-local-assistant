import { mkdir, rm, cp, readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
const root = resolve(import.meta.dirname, ".."),
  dist = join(root, "dist");
const hash = createHash("sha256");
async function hashAssets(dir) {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    const file = join(dir, entry.name);
    hash.update(entry.name + "\0");
    if (entry.isDirectory()) await hashAssets(file);
    else hash.update(await readFile(file));
  }
}
await hashAssets(join(root, "public"));
hash.update(await readFile(join(root, "package-lock.json")));
const revision = hash.digest("hex").slice(0, 12);
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(join(root, "public"), dist, {
  recursive: true,
  filter: (source) => !source.endsWith("doge.png"),
});
const vendors = {
  "leaflet.js": "leaflet/dist/leaflet.js",
  "leaflet.css": "leaflet/dist/leaflet.css",
  "marked.js": "marked/lib/marked.esm.js",
  "purify.js": "dompurify/dist/purify.es.mjs",
};
await mkdir(join(dist, "vendor"), { recursive: true });
for (const [name, source] of Object.entries(vendors))
  await cp(join(root, "node_modules", source), join(dist, "vendor", name));
await cp(
  join(root, "node_modules/leaflet/dist/images"),
  join(dist, "vendor/images"),
  { recursive: true },
);
async function rewrite(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "vendor") await rewrite(file);
      continue;
    }
    if (!/\.(js|html|css)$/.test(file)) continue;
    let s = await readFile(file, "utf8");
    if (entry.name === "index.html")
      s = s.replace(/(href|src)="\/(?!\/)/g, '$1="./');
    // Accept either quote style and spacing: source formatting must not break the build.
    if (entry.name === "connection.js")
      s = s.replace(/const local\s*=.*?;/, "const local = false;");
    s = s
      .replace(/from\s+(['"])\/vendor\//g, "from $1./vendor/")
      .replace(/replaceState\(\s*null,\s*(['"])\1,\s*(['"])\/\?/g, "replaceState(null, $1$1, $2./?")
      .replace(/replaceState\(\s*null,\s*(['"])\1,\s*(['"])\/\2\)/g, "replaceState(null, $1$1, $2./$2)");
    s = s
      .replace(/(from\s+['"])(\.\/[^'"]+\.js)(['"])/g, `$1$2?v=${revision}$3`)
      .replace(
        /((?:src|href)=")([^"]+\.(?:js|css))(")/g,
        `$1$2?v=${revision}$3`,
      );
    await writeFile(file, s);
  }
}
await rewrite(dist);
await writeFile(join(dist, ".nojekyll"), "");
const index = await readFile(join(dist, "index.html"), "utf8");
if (/(?:src|href)="\/(?!\/)/.test(index))
  throw new Error("Root-relative assets would break on a GitHub project site.");
for (const name of await readdir(dist)) {
  if (!name.endsWith(".js")) continue;
  const code = await readFile(join(dist, name), "utf8");
  if (/from\s+['"]\/(?!\/)/.test(code))
    throw new Error(`${name} imports a root-relative module, which would break on a GitHub project site.`);
  if (name === "connection.js" && !/const local = false;/.test(code))
    throw new Error("connection.js was not switched to website mode.");
}
console.log(
  "Built GitHub Pages interface in dist/. Private backend data and credentials are excluded.",
);
