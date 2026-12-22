// prints the release notes: changelog/<version>.md with its image links pointing at the tag on github.
// a tag without that file fails, other runs fall back to the commits since the last tag.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const file = `changelog/${version}.md`;
if (existsSync(file)) {
  const raw = `https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY ?? "vxnsin/glyph"}/v${version}/changelog/img/`;
  console.log(readFileSync(file, "utf8").trim().replace(/(\]\(|src=")(?:\.\/)?img\//g, (_, a) => a + raw));
} else {
  if (process.env.GITHUB_REF_TYPE === "tag") throw new Error(`${file} is missing`);
  let prev = "";
  try { prev = execSync("git describe --tags --abbrev=0 HEAD^", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() + ".."; } catch {}
  console.log(execSync(`git log --no-merges -n 60 --pretty="- %s" ${prev}HEAD`).toString().trim());
}
