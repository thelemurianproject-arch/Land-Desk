// Gives app.js and styles.css a new address on every deploy, so phones never keep an old copy.
import { readFileSync, writeFileSync } from "node:fs";
const v = (process.env.COMMIT_REF || String(Date.now())).slice(0, 12);
const f = "public/index.html";
const html = readFileSync(f, "utf8").replace(/\/(app\.js|styles\.css)(\?v=[^"]*)?"/g, (_, name) => `/${name}?v=${v}"`);
writeFileSync(f, html);
console.log(`stamped ${v}`);
