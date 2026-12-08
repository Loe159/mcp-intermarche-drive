import test from "node:test";
import assert from "node:assert/strict";

import type { IntermarcheConfig } from "../src/config.js";
import { IntermarcheClient } from "../src/intermarche/client.js";
import type { BrowserPort, FetchResponse, SessionGuard } from "../src/types.js";

const baseConfig: IntermarcheConfig = {
  chromeProfileDir: "/tmp/test",
  writesEnabled: true,
  catalogId: "641",
  minIntervalMs: 0,
  jitterMs: 0,
  maxRetries: 0,
  backoffBaseMs: 0,
  cdpTimeoutMs: 1000,
};

class FakeBrowser implements BrowserPort {
  calls: Array<{ url: string; method: string; body?: string; headers?: Record<string, string>; sessionGuard?: SessionGuard }> = [];
  quantity = 1;
  sessionId = "session-test";
  rejectMutation = false;
  acceptSubstitution = true;
  tabUrl = "https://www.intermarche.com/drive-catalogue";

  async status() {
    return { connected: true, url: this.tabUrl, title: "Intermarché" };
  }

  async evaluate<T>(expression: string): Promise<T> {
    if (expression === "navigator.userAgent") return "Test Browser" as T;
    if (expression.includes("itm_device_id")) {
      return { deviceFp: "device-test", sessionId: this.sessionId, rawSession: this.sessionId, rawDevice: "device-test" } as T;
    }
    if (expression.includes("url:location.href")) {
      return {
        url: this.tabUrl,
        title: "Intermarché",
        session: {
          "itm-cart-id": "cart-1",
          "itm-delivery-mode": "DRIVE",
          "itm-store": JSON.stringify({ reference: "10686", catalogId: "641" }),
        },
        local: {},
      } as T;
    }
    throw new Error(`Unexpected evaluate: ${expression}`);
  }

  async fetch(
    _base: string,
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string; sessionGuard?: SessionGuard } = {},
  ): Promise<FetchResponse> {
    const method = options.method ?? "GET";
    this.calls.push({ url, method, body: options.body, headers: options.headers, sessionGuard: options.sessionGuard });
    if (url.includes("byKeywordAndCategory")) {
      return response({
        produits: [
          {
            itemId: "P1",
            idProduit: "EAN1",
            libelle: "Orangina",
            marque: "Orangina",
            prix: 1.9,
            stock: 12,
            dispoCataloguePdv: true,
            tracking: { code: "tracking-1" },
          },
        ],
      });
    }
    const payload = JSON.parse(options.body ?? "{}") as {
      events: Array<{ type: string; itemId?: string; quantity?: number; acceptSubstitution?: boolean }>;
    };
    if (this.rejectMutation && payload.events.length) return { status: 429, ok: false, statusText: "Too Many Requests", text: () => "sensitive error", json: () => ({}) };
    for (const event of payload.events) {
      if (event.type === "QUANTITY" && event.itemId === "P1") this.quantity = event.quantity ?? 0;
      if (event.type === "PRODUCT_SUBSTITUTION" && event.itemId === "P1") {
        this.acceptSubstitution = event.acceptSubstitution ?? false;
      }
    }
    return response({
      id: "cart-1",
      synchronizeDateTime: new Date().toISOString(),
      amount: this.quantity * 1.9,
      itemsNumber: this.quantity,
      carts:
        this.quantity === 0
          ? []
          : [
              {
                catalog: "PDV",
                amount: this.quantity * 1.9,
                itemsNumber: this.quantity,
                items: [
                  {
                    id: "P1",
                    quantity: this.quantity,
                    amount: this.quantity * 1.9,
                    acceptSubstitution: this.acceptSubstitution,
                    item: { itemId: "P1", idProduit: "EAN1", libelle: "Orangina", marque: "Orangina", prix: 1.9 },
                  },
                ],
              },
            ],
    });
  }

  async close() {}
}

test("search sends the current v4 product request with browser identifiers", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  const products = await client.searchProducts("orangina", { pageSize: 3 });
  assert.equal(products[0].id, "P1");
  assert.match(browser.calls[0].url, /\/produits\/v4\/pdvs\/10686\/products\/byKeywordAndCategory$/);
  const payload = JSON.parse(browser.calls[0].body!);
  assert.deepEqual(payload, {
    keyword: "orangina",
    page: 1,
    size: 3,
    filtres: [],
    tri: "pertinence",
    ordreTri: null,
    catalog: ["PDV"],
  });
  assert.equal(browser.calls[0].headers?.["x-itm-device-fp"], "device-test");
});

test("add sends absolute quantity and explicit substitution events", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  const cart = await client.addToCart("P1", 2, false);
  assert.equal(cart.quantityTotal, 3);
  const write = browser.calls.at(-1);
  assert.ok(write);
  const payload = JSON.parse(write.body!) as { events: Array<Record<string, unknown>> };
  assert.equal(payload.events[0].type, "QUANTITY");
  assert.equal(payload.events[0].quantity, 3);
  assert.equal(payload.events[0].trackingCode, undefined);
  assert.equal(payload.events[1].type, "PRODUCT_SUBSTITUTION");
  assert.equal(payload.events[1].acceptSubstitution, false);
});

test("concurrent cart mutations serialize the full read-modify-write cycle", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  const [first, second] = await Promise.all([
    client.addToCart("P1", 2, false),
    client.addToCart("P1", 2, false),
  ]);
  assert.equal(first.quantityTotal, 3);
  assert.equal(second.quantityTotal, 5);
  assert.equal(browser.quantity, 5);
});

test("browserStatus flags a real DataDome challenge page", async () => {
  const browser = new FakeBrowser();
  browser.tabUrl = "https://geo.captcha-delivery.com/captcha/?initialCid=cid&hash=abc";
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  const status = await client.browserStatus();
  assert.equal(
    status.actionRequired,
    "Résous le challenge DataDome dans l'unique onglet Chromium.",
  );
});

test("browserStatus does not flag lookalike hosts or query-string mentions", async () => {
  for (const tabUrl of [
    "https://captcha-delivery.com.evil.example/",
    "https://www.intermarche.com/drive-catalogue?u=geo.captcha-delivery.com",
    "https://evil.example/?redirect=https%3A%2F%2Fgeo.captcha-delivery.com%2Fcaptcha",
  ]) {
    const browser = new FakeBrowser();
    browser.tabUrl = tabUrl;
    const client = new IntermarcheClient(baseConfig, browser, async () => true);
    const status = await client.browserStatus();
    assert.notEqual(
      status.actionRequired,
      "Résous le challenge DataDome dans l'unique onglet Chromium.",
      `tabUrl ${tabUrl} must not be treated as a DataDome challenge`,
    );
  }
});

test("searchProducts rejects both real challenges and lookalike hosts", async () => {
  const challenge = new FakeBrowser();
  challenge.tabUrl = "https://geo.captcha-delivery.com/captcha/?initialCid=cid";
  const challengeClient = new IntermarcheClient(baseConfig, challenge);
  await assert.rejects(() => challengeClient.searchProducts("orangina"), /DataDome/);

  const apex = new FakeBrowser();
  apex.tabUrl = "https://captcha-delivery.com/challenge";
  const apexClient = new IntermarcheClient(baseConfig, apex);
  await assert.rejects(() => apexClient.searchProducts("orangina"), /DataDome/);

  const lookalike = new FakeBrowser();
  lookalike.tabUrl = "https://captcha-delivery.com.evil.example/";
  const lookalikeClient = new IntermarcheClient(baseConfig, lookalike);
  await assert.rejects(() => lookalikeClient.searchProducts("orangina"), /non autorisé/);
  assert.equal(lookalike.calls.length, 0);
});

function response(body: unknown): FetchResponse {
  const text = JSON.stringify(body);
  return { status: 200, ok: true, statusText: "OK", text: () => text, json: () => body };
}

test("writes disabled by default even if caller bypasses MCP registration", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient({ ...baseConfig, writesEnabled: false }, browser, async () => true);
  await assert.rejects(() => client.addToCart("P1", 1), /désactivées/);
  assert.equal(browser.calls.length, 0);
});

test("declined approval never submits mutation events", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => false);
  await assert.rejects(() => client.addToCart("P1", 1), /refusée/);
  assert.equal(browser.quantity, 1);
  assert.ok(browser.calls.every(call => JSON.parse(call.body ?? "{}").events?.length === 0));
});

test("changed cart after approval aborts write", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => { browser.quantity = 2; return true; });
  await assert.rejects(() => client.addToCart("P1", 1), /changé/);
  assert.equal(browser.quantity, 2);
});

test("accumulated quantity cannot exceed limit", async () => {
  const browser = new FakeBrowser();
  browser.quantity = 98;
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  await assert.rejects(() => client.addToCart("P1", 2), /99/);
  assert.equal(browser.quantity, 98);
});

test("status does not expose a URL containing secret parameters", async () => {
  const browser = new FakeBrowser();
  browser.tabUrl += "?secret=example";
  const client = new IntermarcheClient(baseConfig, browser);
  const status = await client.browserStatus();
  assert.ok(!JSON.stringify(status).includes("secret"));
});

test("session change during approval invalidates the mutation", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => {
    browser.sessionId = "different-session"; return true;
  });
  await assert.rejects(() => client.addToCart("P1", 1), /changé/);
  assert.equal(browser.quantity, 1);
});

test("mutation requests are never retried, even when reads allow retries", async () => {
  const browser = new FakeBrowser();
  browser.rejectMutation = true;
  const client = new IntermarcheClient({ ...baseConfig, maxRetries: 2 }, browser, async () => true);
  await assert.rejects(() => client.addToCart("P1", 1), /Modification non confirmée/);
  const writes = browser.calls.filter(call => JSON.parse(call.body ?? "{}").events?.length > 0);
  assert.equal(writes.length, 1);
});

test("approved write carries a browser-side cookie and storage guard", async () => {
  const browser = new FakeBrowser();
  const client = new IntermarcheClient(baseConfig, browser, async () => true);
  await client.addToCart("P1", 1);
  const write = browser.calls.at(-1)!;
  assert.equal(write.sessionGuard?.rawSession, "session-test");
  assert.equal(write.sessionGuard?.storage?.session["itm-cart-id"], "cart-1");
});
