import {
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";

const project = resolve(import.meta.dirname, "..");
const destination = join(project, "resources", "runtime", "web-licenses");
const seen = new Set();
const inventory = [];

function collect(folder, root = false) {
  const real = realpathSync(folder);
  if (seen.has(real)) return;
  seen.add(real);
  const manifest = join(real, "package.json");
  const info = JSON.parse(readFileSync(manifest, "utf8"));
  if (!root) {
    const id = info.name.replaceAll("/", "-") + "-" + info.version;
    const files = readdirSync(real).filter((name) =>
      /^(?:licen[sc]e|copying|notice)(?:[._-].*)?$/i.test(name),
    );
    const packaged = files
      .map((name) => readFileSync(join(real, name), "utf8"))
      .join("\n\n");
    const license =
      packaged ||
      (["rehype-katex", "remark-math"].includes(info.name)
        ? readFileSync(
            join(project, "resources/web-licenses/remark-math-MIT.txt"),
            "utf8",
          )
        : "");
    if (license) writeFileSync(join(destination, id + ".txt"), license);
    inventory.push(
      id +
        " " +
        (info.license ?? "查看项目原始声明") +
        (license ? " " + id + ".txt" : ""),
    );
  }
  const lookup = createRequire(manifest);
  for (const name of Object.keys(info.dependencies ?? {})) {
    const folders = lookup.resolve.paths(name) ?? [];
    for (const modules of [join(dirname(real), "node_modules"), ...folders]) {
      try {
        realpathSync(join(modules, name, "package.json"));
      } catch (failure) {
        if (failure.code !== "ENOENT") throw failure;
        continue;
      }
      collect(join(modules, name));
      break;
    }
  }
}

mkdirSync(destination, { recursive: true });
collect(project, true);
writeFileSync(
  join(destination, "VERSIONS.txt"),
  inventory.sort().join("\n") + "\n",
);
