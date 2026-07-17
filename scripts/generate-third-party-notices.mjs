import { readFileSync, writeFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const entries = new Map();

for (const [path, metadata] of Object.entries(lock.packages || {})) {
  if (!path || !path.includes("node_modules/") || !metadata.version) continue;
  const marker = path.lastIndexOf("node_modules/");
  const name = path.slice(marker + "node_modules/".length);
  const license = Array.isArray(metadata.license)
    ? metadata.license.join(" OR ")
    : String(metadata.license || "Not declared in package-lock.json");
  entries.set(`${name}@${metadata.version}`, { name, version: metadata.version, license });
}

const rows = [...entries.values()]
  .sort((left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version))
  .map(({ name, version, license }) => `| ${name.replaceAll("|", "\\|")} | ${version} | ${license.replaceAll("|", "\\|")} |`);

const output = `# Third-party notices

Investrace uses the following npm packages. Copyright and license rights remain with their respective authors. This inventory is generated from \`package-lock.json\` and is informational; consult each package distribution for its complete license text and notices.

Regenerate this file after dependency changes with \`npm run licenses\`.

| Package | Version | Declared license |
| --- | --- | --- |
${rows.join("\n")}
`;

writeFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), output);
