import { createHash, timingSafeEqual } from "node:crypto";
import { Pool } from "@neondatabase/serverless";
import {
  ActionError,
  addDrink,
  configureDrink,
  deleteDrink,
  marketSnapshot,
  newState,
  normalizeState,
  resetEventData,
  recordSale,
  salePriceCents,
  settleDueRounds,
  undoSale,
  updateMarketState,
  updateEventSchedule,
  updateSettings,
} from "../lib/state.js";

let pool;

function databasePool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new ActionError("Vercel-database ontbreekt: stel DATABASE_URL in.", 503);
  }
  if (!pool) {
    pool = new Pool({connectionString, max: 5, connectionTimeoutMillis: 5000});
  }
  return pool;
}

function verifyOperatorPin(request) {
  const expected = process.env.BEURS_PIN;
  if (!expected) {
    throw new ActionError("Stel eerst de geheime Vercel-variabele BEURS_PIN in.", 503);
  }
  const supplied = String(request.headers["x-beurs-pin"] || "");
  const expectedHash = createHash("sha256").update(expected).digest();
  const suppliedHash = createHash("sha256").update(supplied).digest();
  if (!timingSafeEqual(expectedHash, suppliedHash)) {
    throw new ActionError("Verkoopcode onjuist.", 401);
  }
}

async function withLockedState(operation) {
  let client;
  try {
    client = await databasePool().connect();
  } catch (error) {
    if (error instanceof ActionError) throw error;
    console.error("Could not connect to the jeneverbeurs database", error);
    throw new ActionError("De beursdatabase is tijdelijk niet bereikbaar.", 503);
  }

  let transactionOpen = false;
  let phase = "database";
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query(
      "CREATE TABLE IF NOT EXISTS jeneverbeurs_state " +
      "(id SMALLINT PRIMARY KEY CHECK (id = 1), state JSONB NOT NULL)",
    );
    await client.query(
      "INSERT INTO jeneverbeurs_state (id, state) VALUES (1, $1::jsonb) " +
      "ON CONFLICT (id) DO NOTHING",
      [JSON.stringify(newState())],
    );
    const result = await client.query(
      "SELECT state FROM jeneverbeurs_state WHERE id = 1 FOR UPDATE",
    );
    phase = "state";
    const stateValue = result.rows[0].state;
    const state = normalizeState(
      typeof stateValue === "string" ? JSON.parse(stateValue) : stateValue,
    );
    const now = Date.now() / 1000;
    updateMarketState(state, now);
    settleDueRounds(state, now);
    const response = await operation(state, now);
    phase = "database";
    await client.query(
      "UPDATE jeneverbeurs_state SET state = $1::jsonb WHERE id = 1",
      [JSON.stringify(state)],
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return response;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back the jeneverbeurs transaction", rollbackError);
      }
    }
    if (error instanceof ActionError) throw error;
    if (phase === "state") {
      console.error("Unexpected jeneverbeurs state processing error", error);
      throw error;
    }
    console.error("Could not read or update the jeneverbeurs database", error);
    throw new ActionError("De beursdatabase is tijdelijk niet bereikbaar.", 503);
  } finally {
    client.release();
  }
}

function publicSnapshot(state, now) {
  const snapshot = JSON.parse(JSON.stringify(state));
  delete snapshot._simulation_crash_schedule;
  snapshot.server_time = now;
  snapshot.event_end_at = state.simulation_end_at;
  snapshot.event_closed = state.event_end_mode !== null && now >= state.simulation_end_at;
  snapshot.market = marketSnapshot(state, now);
  snapshot.drinks = snapshot.drinks.map(drink => ({
    ...drink,
    sale_price_cents: salePriceCents(state, drink),
    discount_active: snapshot.market.crash_active,
  }));
  snapshot.pin_required = true;
  return snapshot;
}

function parseBody(request) {
  if (request.body && typeof request.body === "object") return request.body;
  if (typeof request.body === "string") {
    try {
      return JSON.parse(request.body);
    } catch {
      throw new ActionError("De aanvraag bevat geen geldige JSON.");
    }
  }
  throw new ActionError("De aanvraag bevat geen geldige JSON.");
}

export default async function handler(request, response) {
  try {
    if (request.method === "GET" && request.query.action === "state") {
      const state = await withLockedState((current, now) => publicSnapshot(current, now));
      response.setHeader("Cache-Control", "no-store");
      return response.status(200).json(state);
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "GET, POST");
      throw new ActionError("Deze aanvraagmethode wordt niet ondersteund.", 405);
    }

    const data = parseBody(request);
    verifyOperatorPin(request);
    const result = await withLockedState((state, now) => {
      switch (data.action) {
        case "sale":
          return recordSale(state, data);
        case "undo":
          return undoSale(state, data);
        case "add-drink":
          return addDrink(state, data);
        case "configure-drink":
          return configureDrink(state, data);
        case "delete-drink":
          return deleteDrink(state, data);
        case "settings":
          return updateSettings(state, data);
        case "event-settings":
          return updateEventSchedule(state, data, now);
        case "reset-event":
          return resetEventData(state, now);
        default:
          throw new ActionError("Onbekende actie.", 404);
      }
    });
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json(result);
  } catch (error) {
    if (error instanceof ActionError) {
      return response.status(error.status).json({error: error.message});
    }
    console.error("Unexpected jeneverbeurs API error", error);
    return response.status(500).json({error: "Er ging iets mis op de beursserver."});
  }
}
