const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

// Plano Hobby da Vercel: máximo 12 funções serverless. Arquivo em api/
// sem prefixo _ vira função; passar disso derruba o deploy inteiro.
test("funções serverless dentro do limite Hobby (12)", () => {
  const apiDir = path.join(__dirname, "..", "api");
  const functions = [];
  for (const entry of fs.readdirSync(apiDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".js") && !entry.name.startsWith("_")) {
      functions.push(entry.name);
    }
    if (entry.isDirectory()) {
      for (const sub of fs.readdirSync(path.join(apiDir, entry.name))) {
        if (sub.endsWith(".js") && !sub.startsWith("_")) functions.push(`${entry.name}/${sub}`);
      }
    }
  }
  assert.ok(functions.length <= 12, `${functions.length} funções: ${functions.join(", ")}`);
});

test("admin consolidado despacha por action", () => {
  const admin = fs.readFileSync(path.join(__dirname, "..", "api", "admin.js"), "utf8");
  for (const action of ["balance", "customers", "iptv-test", "iptv-providers", "iptv-products"]) {
    assert.match(admin, new RegExp(action));
  }
});
