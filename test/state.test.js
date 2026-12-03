import test from "node:test";
import assert from "node:assert/strict";
import {
  ActionError,
  addDrink,
  deleteDrink,
  marketSnapshot,
  newState,
  recordSale,
  resetEventData,
  settleDueRounds,
  updateEventSchedule,
  undoSale,
} from "../lib/state.js";

const now = Date.parse("2026-01-15T17:00:00Z") / 1000;

test("BEL 20 history stops at the current simulated year", () => {
  const state = newState(now);
  const market = marketSnapshot(state, now + 2 * 60 * 60);

  assert.equal(market.simulation_year, 2002.25);
  assert.equal(market.bel20_history.at(-1).year, market.simulation_year);
  assert.equal(market.bel20_history.at(-1).value, market.bel20_value);
  assert.ok(market.bel20_value > 0);
});

test("adding a jenever validates prices and assigns the next ID", () => {
  const state = newState(now);
  addDrink(state, {
    name: "Citroenjenever",
    cost: "0.60",
    start_price: "2.00",
    min_price: "1.50",
    max_price: "3.00",
    target_units: "5",
  });

  assert.equal(state.drinks.at(-1).id, 4);
  assert.equal(state.drinks.at(-1).name, "Citroenjenever");
  assert.throws(
    () => addDrink(state, {
      name: "Verliesjenever",
      cost: "1.60",
      start_price: "2.00",
      min_price: "1.50",
      max_price: "3.00",
      target_units: "5",
    }),
    ActionError,
  );
});

test("deleting a jenever removes its product and sales history", () => {
  const state = newState(now);
  const drink = state.drinks[1];
  recordSale(state, {id: drink.id}, state.simulation_start_at + 1);

  const result = deleteDrink(state, {id: drink.id});

  assert.match(result.message, /Appeljenever/);
  assert.deepEqual(state.drinks.map(item => item.id), [1, 3]);
  assert.throws(() => deleteDrink(state, {id: drink.id}), ActionError);
});

test("sales, undo and round settlement keep totals and prices consistent", () => {
  const state = newState(now);
  const drink = state.drinks[0];
  const saleTime = state.simulation_start_at + 1;
  const sale = recordSale(state, {id: drink.id}, saleTime);

  assert.match(sale.message, /Graanjenever \+1 verkocht/);
  assert.equal(drink.units_sold_total, 1);
  undoSale(state, {id: drink.id});

  test("an order registers multiple glasses at once", () => {
    const state = newState(now);
    const drink = state.drinks[0];
    const saleTime = state.simulation_start_at + 1;
    const sale = recordSale(state, {id: drink.id, quantity: 4}, saleTime);

    assert.match(sale.message, /\+4 verkocht/);
    assert.equal(drink.units_sold_total, 4);
    assert.equal(drink.round_units_sold, 4);
    assert.equal(drink.sale_log.length, 4);
    assert.throws(
      () => recordSale(state, {id: drink.id, quantity: 4}, saleTime + 0.1),
      /Wacht even/,
    );
  });
  assert.equal(drink.units_sold_total, 0);
  assert.equal(drink.revenue_cents, 0);

  drink.target_units = 1;
  drink.round_units_sold = 2;
  state.next_round_at = now;
  assert.equal(settleDueRounds(state, now), true);
  assert.equal(drink.current_price_cents, 210);
  assert.equal(state.round_number, 2);
});

test("four crash moments are stored server-side with safe spacing", () => {
  const state = newState(now);
  const schedule = state._simulation_crash_schedule;

  assert.equal(schedule.length, 4);
  assert.ok(schedule.every(item => item.at > state.simulation_start_at));
  assert.ok(schedule.every(item => item.at < state.simulation_end_at));
  for (let index = 1; index < schedule.length; index += 1) {
    assert.ok(schedule[index].at - schedule[index - 1].at >= 11 * 60);
  }
});

test("event duration and end-time settings start a new market period", () => {
  const durationState = newState(now);
  updateEventSchedule(durationState, {mode: "duration", duration_hours: "2.5"}, now);
  assert.equal(durationState.simulation_start_at, now);
  assert.equal(durationState.simulation_end_at, now + 2.5 * 60 * 60);
  assert.equal(durationState.event_duration_minutes, 150);

  const endTimeState = newState(now);
  updateEventSchedule(endTimeState, {mode: "end-time", end_time: "01:00"}, now);
  assert.equal(endTimeState.simulation_end_at, now + 7 * 60 * 60);
  assert.throws(
    () => updateEventSchedule(newState(now), {mode: "duration", duration_hours: "0.1"}, now),
    ActionError,
  );
});

test("reset clears sales and restores starting prices without removing settings", () => {
  const state = newState(now);
  updateEventSchedule(state, {mode: "duration", duration_hours: "2"}, now);
  const drink = state.drinks[0];
  recordSale(state, {id: drink.id}, now + 1);
  drink.current_price_cents = 250;
  state.fixed_cost_cents = 1200;
  state.standard_price_cents = 250;

  const result = resetEventData(state, now + 2);

  assert.match(result.message, /gereset/);
  assert.equal(state.drinks.length, 3);
  assert.equal(drink.current_price_cents, drink.start_price_cents);
  assert.equal(drink.units_sold_total, 0);
  assert.equal(drink.revenue_cents, 0);
  assert.deepEqual(drink.sale_log, []);
  assert.deepEqual(drink.rounds, []);
  assert.equal(state.fixed_cost_cents, 1200);
  assert.equal(state.standard_price_cents, 250);
  assert.equal(state.round_number, 1);
  assert.equal(state.simulation_start_at, now + 2);
  assert.equal(state.simulation_end_at, now + 2 + 2 * 60 * 60);
});

test("new sales are rejected after a configured event end", () => {
  const state = newState(now);
  updateEventSchedule(state, {mode: "duration", duration_hours: "0.25"}, now);

  assert.throws(
    () => recordSale(state, {id: state.drinks[0].id}, now + 15 * 60),
    ActionError,
  );
});
