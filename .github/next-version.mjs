// Prints the version to publish: node next-version.mjs <version in package.json> <version on npm>
// Normally the one on npm with the patch number raised. A higher version set by hand in package.json wins.
const [mine, published] = process.argv.slice(2).map(v => {
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw Error(`"${v}" is not a version like 1.2.3`);
  return v.split(".").map(Number);
});
const difference = mine.map((n, i) => n - published[i]).find(d => d) ?? 0;
const [major, minor, patch] = published;
console.log((difference > 0 ? mine : [major, minor, patch + 1]).join("."));
