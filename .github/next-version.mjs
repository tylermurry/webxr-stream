// Prints the version to publish: node next-version.mjs <version in package.json> <version on npm> [version tags...]
// Normally the newest release with the patch number raised. A higher version set by hand in package.json wins.
// npm takes a few minutes to show a new release, but its tag is there right away, so the newest of both counts.
const parse = v => {
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw Error(`"${v}" is not a version like 1.2.3`);
  return v.split(".").map(Number);
};
const compare = (a, b) => a.map((n, i) => n - b[i]).find(d => d) ?? 0;
const [mine, npm, ...tags] = process.argv.slice(2);
const own = parse(mine), newest = [npm, ...tags.map(t => t.replace(/^v/, ""))].map(parse).sort(compare).at(-1);
console.log((compare(own, newest) > 0 ? own : [newest[0], newest[1], newest[2] + 1]).join("."));
