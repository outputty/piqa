import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");

describe("@outputty/piqa loads as a pi package", () => {
  test("package.json publishes @outputty/piqa with only the questions extension", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.equal(pkg.name, "@outputty/piqa");
    assert.equal(pkg.private, undefined);
    assert.equal(pkg.publishConfig.access, "public");
    assert.equal(pkg.license, "Unlicense");
    assert.match(readFileSync(join(ROOT, "LICENSE"), "utf8"), /released into the public domain/);
    assert.ok(pkg.keywords.includes("pi-package"));
    assert.deepEqual(pkg.pi.extensions, ["./extensions/index.ts"]);
    assert.ok(existsSync(join(ROOT, "extensions/index.ts")));
    assert.ok(existsSync(join(ROOT, "extensions/window/app.built.js")));
    assert.ok(existsSync(join(ROOT, "extensions/window/app.built.css")));
  });
});
