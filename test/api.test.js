import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/index.js";

function mockResponse() {
  return {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

test("state route reports a missing database configuration", async () => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "";
  const response = mockResponse();
  try {
    await handler({method: "GET", query: {action: "state"}, headers: {}}, response);
    assert.equal(response.statusCode, 503);
    assert.match(response.payload.error, /DATABASE_URL/);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});

test("product deletion, event settings and reset require the operator PIN", async () => {
  const previousPin = process.env.BEURS_PIN;
  const previousDatabase = process.env.DATABASE_URL;
  process.env.BEURS_PIN = "test-pin";
  delete process.env.DATABASE_URL;
  try {
    for (const body of [
      {action: "delete-drink", id: 1},
      {action: "event-settings", mode: "duration", duration_hours: "2"},
      {action: "reset-event"},
    ]) {
      const response = mockResponse();
      await handler({
        method: "POST",
        body,
        headers: {"x-beurs-pin": "wrong-pin"},
      }, response);
      assert.equal(response.statusCode, 401);
      assert.match(response.payload.error, /Verkoopcode/);
    }
  } finally {
    if (previousPin === undefined) delete process.env.BEURS_PIN;
    else process.env.BEURS_PIN = previousPin;
    if (previousDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabase;
  }
});
