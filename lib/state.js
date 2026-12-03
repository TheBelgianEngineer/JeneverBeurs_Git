import { randomBytes } from "node:crypto";

export const ROUND_SECONDS = 10 * 60;
export const CRASH_SECONDS = 10 * 60;
export const PRICE_STEP_CENTS = 10;
export const CRASH_PRICE_CENTS = 200;
export const SIMULATION_START_YEAR = 1995;
export const SIMULATION_END_YEAR = 2024;
const SIMULATION_CRASH_COUNT = 4;

const BEL20_YEAR_END_VALUES = [
  1690.20, 2051.50, 2579.70, 3411.59, 2806.29, 2968.61, 2764.21, 1882.53,
  2383.76, 2997.60, 3744.63, 4433.57, 3722.23, 1900.09, 2505.20, 2638.70,
  2206.80, 2520.35, 2891.25, 3530.31, 3486.22, 3542.27, 4111.65, 3491.62,
  3907.61, 3623.60, 4071.93, 3860.53, 3662.96, 4326.05,
];

const DEFAULT_DRINKS = [
  ["Graanjenever", 55, 200, 150, 300, 5],
  ["Appeljenever", 70, 220, 160, 320, 4],
  ["Rode jenever", 65, 210, 160, 320, 4],
];

export class ActionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function localParts(timestamp) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Brussels",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp * 1000));
  return Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
}

function shiftDate(parts, days) {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate()};
}

function brusselsTime(date, hour) {
  const utcNoon = Date.UTC(date.year, date.month - 1, date.day, 12);
  const localNoon = localParts(utcNoon / 1000);
  const localNoonAsUtc = Date.UTC(
    localNoon.year,
    localNoon.month - 1,
    localNoon.day,
    localNoon.hour,
  );
  const offset = localNoonAsUtc - utcNoon;
  return (Date.UTC(date.year, date.month - 1, date.day, hour) - offset) / 1000;
}

export function eventBounds(now = Date.now() / 1000) {
  const current = localParts(now);
  const startDate = shiftDate(current, current.hour < 2 ? -1 : 0);
  const endDate = shiftDate(startDate, 1);
  return [brusselsTime(startDate, 18), brusselsTime(endDate, 2)];
}

function endAtLocalTime(time, now) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time));
  if (!match) throw new ActionError("Einduur moet een geldige tijd zijn, bijvoorbeeld 23:30.");
  const current = localParts(now);
  const date = {year: current.year, month: current.month, day: current.day};
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  let endAt = brusselsTime(date, hour) + minute * 60;
  if (endAt <= now) {
    endAt = brusselsTime(shiftDate(date, 1), hour) + minute * 60;
  }
  return endAt;
}

function setSimulationPeriod(state, startAt, endAt) {
  state.simulation_start_at = startAt;
  state.simulation_end_at = endAt;
  state.simulation_crashes_triggered = [];
  state._simulation_crash_schedule = newCrashSchedule(startAt, endAt);
  state.active_crash_year = null;
  state.active_crash_until = 0;
}

function restartSimulationForSettings(state, now) {
  let startAt;
  let endAt;
  if (state.event_end_mode === "duration") {
    startAt = now;
    endAt = now + state.event_duration_minutes * 60;
  } else if (state.event_end_mode === "end-time") {
    startAt = now;
    endAt = endAtLocalTime(state.event_end_time || "02:00", now);
  } else {
    [startAt, endAt] = eventBounds(now);
  }
  setSimulationPeriod(state, startAt, endAt);
}

function randomFraction() {
  return randomBytes(4).readUInt32BE(0) / 0x100000000;
}

function crashCountForDuration(duration) {
  const minimumGap = CRASH_SECONDS + 60;
  const availableDuration = duration * 0.96;
  return Math.max(1, Math.min(
    SIMULATION_CRASH_COUNT,
    Math.floor(availableDuration / minimumGap) + 1,
  ));
}

function newCrashSchedule(startAt, endAt) {
  const duration = endAt - startAt;
  const minimumGap = CRASH_SECONDS + 60;
  const crashCount = crashCountForDuration(duration);
  const slack = Math.max(0, duration * 0.96 - (crashCount - 1) * minimumGap);
  const weights = Array.from(
    {length: crashCount + 1},
    () => -Math.log(Math.max(randomFraction(), Number.EPSILON)),
  );
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  const extraSpacing = weights.map(weight => slack * weight / weightTotal);
  let at = startAt + duration * 0.02 + extraSpacing[0];
  return Array.from({length: crashCount}, (_, index) => {
    const fraction = (at - startAt) / duration;
    const crash = {
      year: Math.floor(SIMULATION_START_YEAR + fraction * (
        SIMULATION_END_YEAR - SIMULATION_START_YEAR
      )),
      at,
    };
    if (index < crashCount - 1) {
      at += minimumGap + extraSpacing[index + 1];
    }
    return crash;
  });
}

function defaultDrink([name, cost, start, minimum, maximum, target], id) {
  return {
    id,
    name,
    cost_cents: cost,
    start_price_cents: start,
    current_price_cents: start,
    min_price_cents: minimum,
    max_price_cents: maximum,
    target_units: target,
    units_sold_total: 0,
    last_sale_at: 0,
    round_units_sold: 0,
    last_round_units_sold: 0,
    sale_log: [],
    round_sale_log: [],
    round_revenue_cents: 0,
    round_gross_profit_cents: 0,
    revenue_cents: 0,
    gross_profit_cents: 0,
    cost_of_sales_cents: 0,
    rounds: [],
  };
}

export function newState(now = Date.now() / 1000) {
  const [startAt, endAt] = eventBounds(now);
  return {
    fixed_cost_cents: 0,
    standard_price_cents: 200,
    event_end_mode: null,
    event_duration_minutes: null,
    event_end_time: null,
    round_number: 1,
    next_round_at: now + ROUND_SECONDS,
    simulation_start_at: startAt,
    simulation_end_at: endAt,
    simulation_crashes_triggered: [],
    _simulation_crash_schedule: newCrashSchedule(startAt, endAt),
    active_crash_year: null,
    active_crash_until: 0,
    drinks: DEFAULT_DRINKS.map((drink, index) => defaultDrink(drink, index + 1)),
  };
}

export function normalizeState(state, now = Date.now() / 1000) {
  const [startAt, endAt] = eventBounds(now);
  state.fixed_cost_cents ??= 0;
  state.standard_price_cents ??= 200;
  state.event_end_mode ??= null;
  state.event_duration_minutes ??= null;
  state.event_end_time ??= null;
  state.round_number ??= 1;
  state.next_round_at ??= now + ROUND_SECONDS;
  state.simulation_start_at ??= startAt;
  state.simulation_end_at ??= endAt;
  state.simulation_crashes_triggered ??= [];
  state.active_crash_year ??= null;
  state.active_crash_until ??= 0;
  if (!Array.isArray(state._simulation_crash_schedule) ||
      state._simulation_crash_schedule.length !==
        crashCountForDuration(state.simulation_end_at - state.simulation_start_at)) {
    state._simulation_crash_schedule = newCrashSchedule(
      state.simulation_start_at,
      state.simulation_end_at,
    );
  }
  for (const drink of state.drinks) {
    drink.start_price_cents ??= drink.current_price_cents;
    drink.rounds ??= [];
    drink.last_sale_at ??= 0;
    drink.round_units_sold ??= 0;
    drink.last_round_units_sold ??= 0;
    drink.round_sale_log ??= [];
    drink.round_revenue_cents ??= 0;
    drink.round_gross_profit_cents ??= 0;
    drink.sale_log ??= [];
    drink.revenue_cents ??= 0;
    drink.gross_profit_cents ??= 0;
    drink.cost_of_sales_cents ??= drink.revenue_cents - drink.gross_profit_cents;
  }
  return state;
}

function simulationYearValue(year) {
  const boundedYear = Math.min(SIMULATION_END_YEAR, Math.max(SIMULATION_START_YEAR, year));
  const wholeYear = Math.floor(boundedYear);
  const fraction = boundedYear - wholeYear;
  const start = BEL20_YEAR_END_VALUES[wholeYear - SIMULATION_START_YEAR];
  const end = BEL20_YEAR_END_VALUES[Math.min(
    wholeYear + 1,
    SIMULATION_END_YEAR,
  ) - SIMULATION_START_YEAR];
  return start + (end - start) * fraction;
}

export function updateMarketState(state, now = Date.now() / 1000) {
  normalizeState(state, now);
  const [startAt, endAt] = eventBounds(now);
  let changed = false;
  if (state.event_end_mode === null &&
      now >= state.simulation_end_at && localParts(now).hour >= 18) {
    state.simulation_start_at = startAt;
    state.simulation_end_at = endAt;
    state.simulation_crashes_triggered = [];
    state._simulation_crash_schedule = newCrashSchedule(startAt, endAt);
    state.active_crash_year = null;
    state.active_crash_until = 0;
    changed = true;
  }

  if (state.active_crash_until <= now && state.active_crash_year !== null) {
    state.active_crash_year = null;
    state.active_crash_until = 0;
    changed = true;
  }

  for (const [index, crash] of state._simulation_crash_schedule.entries()) {
    if (now >= state.simulation_end_at) break;
    if (state.simulation_crashes_triggered.includes(index) || now < crash.at) continue;
    state.simulation_crashes_triggered.push(index);
    changed = true;
    if (now < crash.at + CRASH_SECONDS) {
      state.active_crash_year = crash.year;
      state.active_crash_until = Math.min(
        crash.at + CRASH_SECONDS,
        state.simulation_end_at,
      );
    }
  }
  return changed;
}

export function marketSnapshot(state, now = Date.now() / 1000) {
  updateMarketState(state, now);
  const duration = state.simulation_end_at - state.simulation_start_at;
  const progress = Math.min(1, Math.max(0, (now - state.simulation_start_at) / duration));
  const year = SIMULATION_START_YEAR + progress * (
    SIMULATION_END_YEAR - SIMULATION_START_YEAR
  );
  const history = [];
  for (let index = 0; index <= Math.floor((year - SIMULATION_START_YEAR) * 4); index += 1) {
    const sampleYear = SIMULATION_START_YEAR + index / 4;
    history.push({year: sampleYear, value: simulationYearValue(sampleYear)});
  }
  history.push({year, value: simulationYearValue(year)});
  const value = simulationYearValue(year);
  const initialValue = BEL20_YEAR_END_VALUES[0];
  return {
    simulation_start_at: state.simulation_start_at,
    simulation_end_at: state.simulation_end_at,
    simulation_progress: progress,
    simulation_year: year,
    bel20_value: value,
    bel20_change_percent: (value / initialValue - 1) * 100,
    bel20_history: history,
    crash_active: state.active_crash_year !== null,
    active_crash_year: state.active_crash_year,
    active_crash_until: state.active_crash_until,
  };
}

export function salePriceCents(state, drink) {
  return state.active_crash_year !== null ? CRASH_PRICE_CENTS : drink.current_price_cents;
}

export function settleDueRounds(state, now = Date.now() / 1000) {
  const eventEndAt = state.event_end_mode === null ? Infinity : state.simulation_end_at;
  if (now < state.next_round_at || state.next_round_at > eventEndAt) return false;
  while (now >= state.next_round_at && state.next_round_at <= eventEndAt) {
    const roundEndedAt = state.next_round_at;
    for (const drink of state.drinks) {
      const sold = drink.round_units_sold;
      let price = drink.current_price_cents;
      drink.last_round_units_sold = sold;
      drink.rounds.push({
        round_number: state.round_number,
        time: new Date(roundEndedAt * 1000).toISOString(),
        sold_units: sold,
        price_cents: price,
        revenue_cents: drink.round_revenue_cents,
        gross_profit_cents: drink.round_gross_profit_cents,
      });
      if (sold > drink.target_units) price += PRICE_STEP_CENTS;
      else if (sold < drink.target_units) price -= PRICE_STEP_CENTS;
      drink.current_price_cents = Math.min(
        drink.max_price_cents,
        Math.max(drink.min_price_cents, price),
      );
      drink.round_units_sold = 0;
      drink.round_sale_log = [];
      drink.round_revenue_cents = 0;
      drink.round_gross_profit_cents = 0;
    }
    state.round_number += 1;
    state.next_round_at += ROUND_SECONDS;
  }
  return true;
}

function required(data, key) {
  if (!(key in data)) throw new ActionError(`Veld ontbreekt: ${key}.`);
  return data[key];
}

function euroToCents(value, label) {
  const text = String(value).trim().replace(",", ".");
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) {
    throw new ActionError(`${label} moet een bedrag in euro zijn, maximaal 2 decimalen.`);
  }
  const unsignedText = text.startsWith("-") ? text.slice(1) : text;
  const [whole, fraction = ""] = unsignedText.split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) {
    throw new ActionError(`${label} is te groot.`);
  }
  return text.startsWith("-") ? -cents : cents;
}

function stepPrice(value, label) {
  const cents = euroToCents(value, label);
  if (cents < 0 || cents % PRICE_STEP_CENTS !== 0) {
    throw new ActionError(`${label} moet een niet-negatieve veelvoud van € 0,10 zijn.`);
  }
  return cents;
}

function parseInteger(value, label, minimum) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || String(value).trim() !== String(result) || result < minimum) {
    throw new ActionError(`${label} moet een geheel getal van minimaal ${minimum} zijn.`);
  }
  return result;
}

function euro(cents) {
  return `€ ${(cents / 100).toFixed(2).replace(".", ",")}`;
}

function findDrink(state, id) {
  const drinkId = parseInteger(required({id}, "id"), "Jenever-ID", 1);
  const drink = state.drinks.find(item => item.id === drinkId);
  if (!drink) throw new ActionError("Deze jenever bestaat niet (meer).");
  return drink;
}

export function addDrink(state, data) {
  const name = String(required(data, "name")).trim();
  if (!name || name.length > 60) throw new ActionError("Naam moet 1 tot 60 tekens bevatten.");
  if (state.drinks.some(drink => drink.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new ActionError("Er bestaat al een jenever met deze naam.");
  }
  const cost = euroToCents(required(data, "cost"), "Inkoopprijs");
  const start = stepPrice(required(data, "start_price"), "Startprijs");
  const minimum = stepPrice(required(data, "min_price"), "Bodemprijs");
  const maximum = stepPrice(required(data, "max_price"), "Maximumprijs");
  const target = parseInteger(required(data, "target_units"), "Verkoopdoel", 1);
  if (cost < 0) throw new ActionError("Inkoopprijs mag niet negatief zijn.");
  if (minimum <= cost) {
    throw new ActionError("Bodemprijs moet hoger zijn dan de inkoopprijs om per portie winst te maken.");
  }
  if (minimum > start || start > maximum) {
    throw new ActionError("Vereist: bodemprijs ≤ startprijs ≤ maximumprijs.");
  }
  state.drinks.push(defaultDrink(
    [name, cost, start, minimum, maximum, target],
    Math.max(0, ...state.drinks.map(drink => drink.id)) + 1,
  ));
  return {message: "Jenever toegevoegd."};
}

export function configureDrink(state, data) {
  const drink = findDrink(state, required(data, "id"));
  const cost = euroToCents(required(data, "cost"), "Inkoopprijs");
  const price = stepPrice(required(data, "price"), "Huidige prijs");
  const minimum = stepPrice(required(data, "min_price"), "Bodemprijs");
  const maximum = stepPrice(required(data, "max_price"), "Maximumprijs");
  const target = parseInteger(required(data, "target_units"), "Verkoopdoel", 1);
  if (cost < 0) throw new ActionError("Inkoopprijs mag niet negatief zijn.");
  if (minimum <= cost) {
    throw new ActionError("Bodemprijs moet hoger zijn dan de inkoopprijs om per portie winst te maken.");
  }
  if (minimum > price || price > maximum) {
    throw new ActionError("Vereist: bodemprijs ≤ huidige prijs ≤ maximumprijs.");
  }
  Object.assign(drink, {
    cost_cents: cost,
    current_price_cents: price,
    min_price_cents: minimum,
    max_price_cents: maximum,
    target_units: target,
  });
  return {message: "Jeneverinstellingen opgeslagen."};
}

export function deleteDrink(state, data) {
  const drink = findDrink(state, required(data, "id"));
  state.drinks = state.drinks.filter(item => item.id !== drink.id);
  return {message: `${drink.name} en de bijbehorende verkoopgeschiedenis zijn verwijderd.`};
}

export function recordSale(state, data, now = Date.now() / 1000) {
  updateMarketState(state, now);
  if (state.event_end_mode !== null && now >= state.simulation_end_at) {
    throw new ActionError("De jeneverbeurs is afgelopen; nieuwe verkopen zijn gesloten.", 409);
  }
  const drink = findDrink(state, required(data, "id"));
  const quantity = data.quantity === undefined ? 1 : Number(data.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new ActionError("Aantal moet een geheel getal van 1 tot 99 zijn.");
  }
  if (now - drink.last_sale_at < 0.3) {
    throw new ActionError("Wacht even voor je nog een glas van deze jenever registreert.", 429);
  }
  drink.last_sale_at = now;
  const price = salePriceCents(state, drink);
  drink.units_sold_total += quantity;
  drink.round_units_sold += quantity;
  drink.revenue_cents += price * quantity;
  drink.gross_profit_cents += (price - drink.cost_cents) * quantity;
  drink.cost_of_sales_cents += drink.cost_cents * quantity;
  drink.round_revenue_cents += price * quantity;
  drink.round_gross_profit_cents += (price - drink.cost_cents) * quantity;
  for (let index = 0; index < quantity; index += 1) {
    const sale = {price_cents: price, cost_cents: drink.cost_cents, round_number: state.round_number};
    drink.sale_log.push(sale);
    drink.round_sale_log.push(sale);
  }
  return {
    message: `${drink.name} +${quantity} verkocht voor ${euro(price * quantity)} (${drink.round_units_sold} deze ronde).`,
  };
}

export function undoSale(state, data) {
  const drink = findDrink(state, required(data, "id"));
  if (!drink.sale_log.length) throw new ActionError("Er is nog geen verkoop om ongedaan te maken.");
  const sale = drink.sale_log.pop();
  const {price_cents: price, cost_cents: cost, round_number: saleRound} = sale;
  drink.units_sold_total -= 1;
  drink.revenue_cents -= price;
  drink.gross_profit_cents -= price - cost;
  drink.cost_of_sales_cents -= cost;
  if (saleRound === state.round_number) {
    drink.round_units_sold -= 1;
    drink.round_revenue_cents -= price;
    drink.round_gross_profit_cents -= price - cost;
    if (drink.round_sale_log.length) drink.round_sale_log.pop();
  } else {
    for (const [index, round] of drink.rounds.entries()) {
      if ((round.round_number ?? index + 1) !== saleRound) continue;
      round.sold_units -= 1;
      round.revenue_cents -= price;
      round.gross_profit_cents -= price - cost;
      if (saleRound === state.round_number - 1) {
        drink.last_round_units_sold = round.sold_units;
      }
      break;
    }
  }
  return {message: `${drink.name}: laatste verkoop van ${euro(price)} ongedaan gemaakt.`};
}

export function updateSettings(state, data) {
  const fixedCost = euroToCents(required(data, "fixed_cost"), "Vaste kosten");
  const standardPrice = stepPrice(required(data, "standard_price"), "Standaard shotprijs");
  if (fixedCost < 0) throw new ActionError("Vaste kosten mogen niet negatief zijn.");
  state.fixed_cost_cents = fixedCost;
  state.standard_price_cents = standardPrice;
  return {message: "Vaste kosten en standaard shotprijs opgeslagen."};
}

export function updateEventSchedule(state, data, now = Date.now() / 1000) {
  const mode = String(required(data, "mode"));
  if (mode === "duration") {
    const hours = Number(required(data, "duration_hours"));
    const quarterHours = Math.round(hours * 4);
    if (!Number.isFinite(hours) || hours < 0.25 || hours > 24 ||
        Math.abs(hours * 4 - quarterHours) > 1e-8) {
      throw new ActionError("Duur moet tussen 0,25 en 24 uur liggen, in stappen van 15 minuten.");
    }
    state.event_end_mode = "duration";
    state.event_duration_minutes = quarterHours * 15;
    state.event_end_time = null;
  } else if (mode === "end-time") {
    const endTime = String(required(data, "end_time"));
    endAtLocalTime(endTime, now);
    state.event_end_mode = "end-time";
    state.event_duration_minutes = null;
    state.event_end_time = endTime;
  } else {
    throw new ActionError("Kies een duur of een einduur voor de jeneverbeurs.");
  }
  restartSimulationForSettings(state, now);
  return {message: "De looptijd van de jeneverbeurs is ingesteld."};
}

export function resetEventData(state, now = Date.now() / 1000) {
  normalizeState(state, now);
  for (const drink of state.drinks) {
    drink.current_price_cents = drink.start_price_cents;
    drink.units_sold_total = 0;
    drink.last_sale_at = 0;
    drink.round_units_sold = 0;
    drink.last_round_units_sold = 0;
    drink.sale_log = [];
    drink.round_sale_log = [];
    drink.round_revenue_cents = 0;
    drink.round_gross_profit_cents = 0;
    drink.revenue_cents = 0;
    drink.gross_profit_cents = 0;
    drink.cost_of_sales_cents = 0;
    drink.rounds = [];
  }
  state.round_number = 1;
  state.next_round_at = now + ROUND_SECONDS;
  restartSimulationForSettings(state, now);
  return {
    message: "Verkoopgegevens en rondes gereset; jenevers en instellingen zijn behouden.",
  };
}
