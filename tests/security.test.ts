import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, statSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedApiUrl, prepareProfile, ChromeSession, ORIGIN } from "../src/browser.js";

test("only fixed HTTPS API destinations are accepted", () => {
  assert.ok(allowedApiUrl(ORIGIN + "/api/service/produits/v4/pdvs/10686/products/byKeywordAndCategory"));
  assert.ok(allowedApiUrl(ORIGIN + "/api/service/panier/v1/stores/10686/carts?actions=VALUATION"));
  for (const url of [
    "https://evil.example/api/service/panier/v1/stores/10686/carts",
    "https://www.intermarche.com.evil.example/api/service/panier/v1/stores/10686/carts",
    "http://www.intermarche.com/api/service/panier/v1/stores/10686/carts",
    "https://www.intermarche.com/api/account",
    "https://user:pass@www.intermarche.com/api/service/panier/v1/stores/10686/carts",
    "https://www.intermarche.com/api/service/panier/v1/stores/%2e%2e/carts",
  ]) assert.equal(allowedApiUrl(url), false, url);
});

test("profile is dedicated, private, and not a symlink", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "itm-security-"));
  try {
    const personal = join(root, "personal");
    mkdirSync(personal);
    writeFileSync(join(personal, "Preferences"), "{}");
    assert.throws(() => prepareProfile(personal), /dédié/);
    const dedicated = join(root, "dedicated");
    assert.equal(prepareProfile(dedicated), dedicated);
    assert.equal(statSync(dedicated).mode & 0o777, 0o700);
    assert.equal(prepareProfile(dedicated), dedicated);
    const link = join(root, "link");
    symlinkSync(dedicated, link);
    assert.throws(() => prepareProfile(link), /sûr/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("browser rejects forbidden destinations before starting Chromium", async () => {
  const browser = new ChromeSession({ profileDir: "/unused", timeoutMs: 1000 });
  await assert.rejects(() => browser.fetch(ORIGIN, "https://evil.example/", { method: "POST" }), /refusée/);
  await assert.rejects(() => browser.fetch(ORIGIN, ORIGIN + "/api/account", { method: "POST" }), /refusée/);
  await browser.close();
});

test("private CDP pipe works with an inherited-fd test process", { skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "itm-pipe-"));
  const executable = join(root, "fake-chromium");
  const source = [
    "#!/usr/bin/env node",
    "const fs = require('node:fs');",
    "const flags = process.argv.slice(2);",
    "if (!flags.includes('--remote-debugging-pipe') || flags.some(s=>s.includes('--remote-debugging-port'))) process.exit(1);",
    "let buffer = '';",
    "const input = fs.createReadStream(null, {fd: 3});",
    "input.on('data', chunk => { buffer += chunk; let end; while((end=buffer.indexOf('\\0'))!==-1) {",
    "const req = JSON.parse(buffer.slice(0,end)); buffer=buffer.slice(end+1); let result={};",
    "if(req.method==='Target.getTargets') result={targetInfos:[{type:'page',url:'about:blank',targetId:'tab'}]};",
    "else if(req.method==='Target.attachToTarget') result={sessionId:'session'};",
    "else if(req.method==='Runtime.evaluate') result={result:{value:{connected:true,url:'https://www.intermarche.com/drive-catalogue'}}};",
    "fs.writeSync(4,JSON.stringify({id:req.id,result})+'\\0'); }});",
  ].join("\n");
  writeFileSync(executable, source, { mode: 0o700 });
  const browser = new ChromeSession({ chromePath: executable, profileDir: join(root, "profile"), timeoutMs: 2000 });
  try {
    assert.equal((await browser.status()).connected, true);
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});
