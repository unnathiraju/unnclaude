const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const appSource = fs.readFileSync(
  path.join(__dirname, "..", "script.js"),
  "utf8",
);
const htmlSource = fs.readFileSync(
  path.join(__dirname, "..", "index.html"),
  "utf8",
);

const collectText = (element) =>
  `${element.textContent}${element.children.map(collectText).join("")}`;

const collectTagNames = (element) => [
  element.tagName,
  ...element.children.flatMap(collectTagNames),
];

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.classList = {
      toggle: (name, force) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) {
          names.add(name);
        } else {
          names.delete(name);
        }
        this.className = [...names].join(" ");
      },
    };
  }

  addEventListener(name, callback) {
    this.listeners[name] = callback;
  }

  dispatch(name) {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    this.listeners[name]?.(event);
    return event;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  append(...elements) {
    this.children.push(...elements);
  }

  replaceChildren(...elements) {
    this.children = [...elements];
  }

  reset() {
    const elements = Object.values(this.elementsById || {});
    for (const element of elements) {
      if (element.id === "transaction-amount" || element.id === "transaction-note") {
        element.value = "";
      } else if (element.id === "transaction-type") {
        element.value = "Expense";
      }
    }
  }

  get innerHTML() {
    return this.children.map((child) => child.innerHTML || child.textContent).join("");
  }
}

const createStorage = (seed = {}, options = {}) => {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) {
      if (options.failReads) {
        throw new Error("storage read denied");
      }
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      if (options.failWrites) {
        throw new Error("storage quota exceeded");
      }
      values.set(key, String(value));
    },
  };
};

const createApp = (storage = createStorage()) => {
  const ids = [
    "transaction-date",
    "transaction-form",
    "transaction-type",
    "transaction-amount",
    "transaction-note",
    "transaction-history",
    "empty-state",
    "balance-amount",
    "save-transaction",
    "form-error",
    "save-status",
    "load-error",
    "retry-load",
    "amount-error",
    "type-error",
    "date-error",
    "history-filter",
    "filter-empty-state",
    "filter-status",
    "filter-error",
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  Object.entries(elements).forEach(([id, element]) => {
    element.id = id;
  });
  elements["transaction-form"].elementsById = elements;
  elements["transaction-type"].value = "Expense";
  elements["history-filter"].value = "all";

  let nextId = 1;
  const window = {
    localStorage: storage,
    crypto: {
      randomUUID: () => `test-${nextId++}`,
    },
  };
  const document = {
    getElementById: (id) => elements[id] || null,
    createElement: (tagName) => new FakeElement(tagName),
  };
  const context = vm.createContext({ window, document, console });
  vm.runInContext(
    `${appSource}\n;globalThis.__appTest = {
      parseAmountToPaise,
      formatINR,
      calculateAvailableBalance,
      getLocalDateString,
      formatTransactionDate,
      isValidTransactionDate,
      validateTransaction,
      filterTransactions,
      transactionRepository
    };`,
    context,
    { filename: "script.js" },
  );

  return { context, elements, storage };
};

const transactionsFrom = (storage) =>
  JSON.parse(storage.values.get("transactions")).transactions;

test("integration: index.html exposes every required app control and local asset", () => {
  for (const id of [
    "transaction-date",
    "transaction-form",
    "transaction-type",
    "transaction-amount",
    "transaction-note",
    "transaction-history",
    "empty-state",
    "balance-amount",
    "save-transaction",
    "form-error",
    "save-status",
    "load-error",
    "retry-load",
    "amount-error",
    "type-error",
    "date-error",
    "history-filter",
    "filter-empty-state",
    "filter-status",
    "filter-error",
  ]) {
    assert.match(htmlSource, new RegExp(`\\bid="${id}"`), `missing #${id}`);
  }

  assert.match(htmlSource, /<form\b[^>]*id="transaction-form"/);
  assert.match(htmlSource, /<button\b[^>]*id="save-transaction"[^>]*type="submit"/);
  assert.match(htmlSource, /<link\b[^>]*href="styles\.css"/);
  assert.match(htmlSource, /<script\b[^>]*src="script\.js"/);
  assert.doesNotMatch(htmlSource, /id="(?:budget|expense-title|edit|delete)[^"]*"/i);
});

test("unit: amount parsing accepts positive INR cents and rejects invalid precision", () => {
  const { context } = createApp();
  const { parseAmountToPaise } = context.__appTest;

  assert.equal(parseAmountToPaise("0.01"), 1);
  assert.equal(parseAmountToPaise("12.30"), 1230);
  assert.equal(parseAmountToPaise(".5"), 50);
  for (const invalid of ["", "0", "-1", "abc", "1.234", "90071992547409.92"]) {
    assert.equal(parseAmountToPaise(invalid), null, `expected ${invalid} to reject`);
  }
});

test("unit: balance starts at INR 100 and applies integer-paise entries", () => {
  const { context } = createApp();
  const { calculateAvailableBalance, formatINR } = context.__appTest;
  const transactions = [
    { type: "Money Received", amountInPaise: 10050 },
    { type: "Expense", amountInPaise: 2525 },
  ];

  assert.equal(calculateAvailableBalance([]), 10000);
  assert.equal(
    calculateAvailableBalance([{ type: "Expense", amountInPaise: 1234 }]),
    8766,
  );
  assert.equal(
    calculateAvailableBalance([{ type: "Money Received", amountInPaise: 1234 }]),
    11234,
  );
  assert.equal(calculateAvailableBalance(transactions), 17525);
  assert.equal(
    calculateAvailableBalance([{ type: "Expense", amountInPaise: 101234 }]),
    -91234,
  );
  assert.throws(
    () =>
      calculateAvailableBalance([
        { type: "Money Received", amountInPaise: Number.MAX_SAFE_INTEGER },
      ]),
    /available balance is outside the supported range/i,
  );
  assert.equal(formatINR(0), "₹0.00");
  assert.equal(formatINR(7525), "₹75.25");
  assert.equal(formatINR(-100001), "-₹1,000.01");
});

test("unit: calendar dates validate leap days and display DD/MM/YYYY", () => {
  const { context } = createApp();
  const { formatTransactionDate, getLocalDateString, isValidTransactionDate } =
    context.__appTest;

  assert.equal(isValidTransactionDate("2024-02-29"), true);
  assert.equal(isValidTransactionDate("2023-02-29"), false);
  assert.equal(isValidTransactionDate("2026-13-01"), false);
  assert.equal(formatTransactionDate("2026-10-14"), "14/10/2026");
  assert.equal(getLocalDateString(new Date(2026, 9, 14)), "2026-10-14");
});

test("unit: validation identifies amount, type, and date errors", () => {
  const { context } = createApp();
  const { validateTransaction } = context.__appTest;
  const result = validateTransaction({
    amount: "1.234",
    type: "Credit",
    date: "2023-02-29",
  });

  assert.equal(result.isValid, false);
  assert.deepEqual(Object.keys(result.errors).sort(), ["amount", "date", "type"]);
});

test("unit: legacy migration maps whole and fractional rupees without rounding", () => {
  const storage = createStorage({
    budget: "9999",
    expenses: JSON.stringify([
      { title: "Whole", amount: 12 },
      { title: "Paise", amount: 12.34 },
    ]),
  });
  const { context } = createApp(storage);

  const migrated = context.__appTest.transactionRepository.load();
  assert.deepEqual(
    JSON.parse(JSON.stringify(migrated)).map(({ amountInPaise, type, note }) => ({
      amountInPaise,
      type,
      note,
    })),
    [
      { amountInPaise: 1200, type: "Expense", note: "Whole" },
      { amountInPaise: 1234, type: "Expense", note: "Paise" },
    ],
  );
  assert.equal(storage.values.get("budget"), "9999");
  assert.equal(storage.values.get("expenses"), JSON.stringify([
    { title: "Whole", amount: 12 },
    { title: "Paise", amount: 12.34 },
  ]));
  assert.equal(context.__appTest.transactionRepository.load().length, 2);
});

test("unit: malformed legacy input does not partially write migrated transactions", () => {
  const originalExpenses = JSON.stringify([
    { title: "Valid", amount: 10.25 },
    { title: "Invalid", amount: 0 },
  ]);
  const storage = createStorage({ budget: "450", expenses: originalExpenses });
  const { context } = createApp(storage);

  assert.throws(() => context.__appTest.transactionRepository.load(), /legacy expense 2/i);
  assert.equal(storage.values.has("transactions"), false);
  assert.equal(storage.values.get("expenses"), originalExpenses);
  assert.equal(storage.values.get("budget"), "450");
});

test("integration: empty app loads; saving transaction persists, renders, and updates balance", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);

  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(elements["balance-amount"].hidden, false);
  assert.equal(elements["empty-state"].hidden, false);
  assert.equal(elements["save-transaction"].disabled, false);

  elements["transaction-amount"].value = "12.34";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = "Lunch";
  const event = elements["transaction-form"].dispatch("submit");

  assert.equal(event.prevented, true);
  assert.equal(elements["save-status"].textContent, "Transaction added.");
  assert.equal(elements["balance-amount"].textContent, "₹87.66");
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(transactionsFrom(storage).length, 1);
  const history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Expense"), true);
  assert.equal(history.includes("₹12.34"), true);
  assert.equal(history.includes("14/10/2026"), true);
  assert.equal(history.includes("Lunch"), true);
});

test("integration: invalid submission shows field feedback and does not persist", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);
  elements["transaction-amount"].value = "0";
  elements["transaction-date"].value = "2026-10-14";

  elements["transaction-form"].dispatch("submit");

  assert.equal(elements["amount-error"].textContent.length > 0, true);
  assert.equal(elements["transaction-amount"].attributes["aria-invalid"], "true");
  assert.equal(transactionsFrom(storage).length, 0);
});

test("integration: reload restores saved records without changing balance", () => {
  const storage = createStorage();
  let app = createApp(storage);
  app.elements["transaction-amount"].value = "100.50";
  app.elements["transaction-type"].value = "Money Received";
  app.elements["transaction-date"].value = "2026-10-14";
  app.elements["transaction-form"].dispatch("submit");

  assert.equal(app.elements["balance-amount"].textContent, "₹200.50");
  app.elements["transaction-amount"].value = "12.34";
  app.elements["transaction-type"].value = "Expense";
  app.elements["transaction-date"].value = "2026-10-14";
  app.elements["transaction-note"].value = "Lunch";
  app.elements["transaction-form"].dispatch("submit");
  assert.equal(app.elements["balance-amount"].textContent, "₹188.16");

  app = createApp(storage);
  assert.equal(app.elements["balance-amount"].textContent, "₹188.16");
  assert.equal(app.elements["empty-state"].hidden, true);
  assert.equal(transactionsFrom(storage).length, 2);
  const history = collectText(app.elements["transaction-history"]);
  assert.equal(history.includes("Money Received"), true);
  assert.equal(history.includes("₹100.50"), true);
  assert.equal(history.includes("Expense"), true);
  assert.equal(history.includes("₹12.34"), true);
  assert.equal(history.includes("14/10/2026"), true);
  assert.equal(history.includes("Lunch"), true);
});

test("integration: markup-like notes are rendered as literal text", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);
  const noteValue = "<img src=x onerror=alert(1)>";

  elements["transaction-amount"].value = "1";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = noteValue;
  elements["transaction-form"].dispatch("submit");

  const history = elements["transaction-history"];
  assert.equal(collectText(history).includes(noteValue), true);
  assert.equal(collectTagNames(history).includes("img"), false);
});

test("integration: failed save preserves form, state, and no-success feedback", () => {
  const initialEnvelope = JSON.stringify({ schemaVersion: 1, transactions: [] });
  const storage = createStorage(
    { transactions: initialEnvelope },
    { failWrites: true },
  );
  const { elements } = createApp(storage);
  elements["transaction-amount"].value = "5.25";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = "Keep this";

  elements["transaction-form"].dispatch("submit");

  assert.match(elements["form-error"].textContent, /could not be saved/i);
  assert.equal(elements["save-status"].textContent, "");
  assert.equal(elements["transaction-amount"].value, "5.25");
  assert.equal(elements["transaction-note"].value, "Keep this");
  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(storage.values.get("transactions"), initialEnvelope);
});

test("integration: corrupt storage shows an error, hides empty state, and disables submit", () => {
  const storage = createStorage({ transactions: "{bad json" });
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(elements["balance-amount"].hidden, true);
  assert.equal(elements["save-transaction"].disabled, true);
  assert.equal(elements["retry-load"].className.includes("hide"), false);
});

test("integration: storage read failure is visible and retry loads after recovery", () => {
  const options = { failReads: true };
  const storage = createStorage({}, options);
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["balance-amount"].hidden, true);
  assert.equal(elements["save-transaction"].disabled, true);

  options.failReads = false;
  elements["retry-load"].dispatch("click");

  assert.equal(elements["load-error"].className.includes("hide"), true);
  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(elements["save-transaction"].disabled, false);
  assert.equal(elements["empty-state"].hidden, false);
});

test("integration: unsafe legacy value blocks migration without altering source keys", () => {
  const expenses = JSON.stringify([
    { title: "First", amount: 12.34 },
    { title: "Bad precision", amount: 2.345 },
  ]);
  const storage = createStorage({ budget: "800", expenses });
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(storage.values.has("transactions"), false);
  assert.equal(storage.values.get("expenses"), expenses);
  assert.equal(storage.values.get("budget"), "800");
});

// ---- KAN-4: filter transactions by type ----

const makeTx = (id, type, amountInPaise, note) => ({
  id,
  type,
  amountInPaise,
  date: "2026-10-14",
  ...(note === undefined ? {} : { note }),
});

const mixedTransactions = () => [
  makeTx("t1", "Money Received", 5000, "Pocket money"),
  makeTx("t2", "Expense", 1200, "Lunch"),
  makeTx("t3", "Money Received", 2500),
  makeTx("t4", "Expense", 300, "Pen"),
];

const seedStorage = (list, options) =>
  createStorage(
    { transactions: JSON.stringify({ schemaVersion: 1, transactions: list }) },
    options,
  );

const selectFilter = (elements, value) => {
  elements["history-filter"].value = value;
  elements["history-filter"].dispatch("change");
};

const renderedTypes = (elements) =>
  elements["transaction-history"].children.flatMap((list) =>
    list.children.map((item) => item.children[0].children[0].textContent),
  );

const renderedText = (elements) => collectText(elements["transaction-history"]);

test("unit: filterTransactions maps Income, Expenses and All by stored type", () => {
  const { context } = createApp();
  const { filterTransactions } = context.__appTest;
  const all = mixedTransactions();
  const ids = (result) => Array.from(result, (item) => item.id);

  assert.deepEqual(ids(filterTransactions(all, "income")), ["t1", "t3"]);
  assert.deepEqual(ids(filterTransactions(all, "expenses")), ["t2", "t4"]);
  assert.deepEqual(ids(filterTransactions(all, "all")), ["t1", "t2", "t3", "t4"]);
  assert.deepEqual(ids(filterTransactions([], "income")), []);
});

test("unit: filterTransactions subsets are disjoint, union equals All, order preserved", () => {
  const { context } = createApp();
  const { filterTransactions } = context.__appTest;
  const all = mixedTransactions();
  const income = Array.from(filterTransactions(all, "income"), (item) => item.id);
  const expenses = Array.from(filterTransactions(all, "expenses"), (item) => item.id);

  assert.equal(income.some((id) => expenses.includes(id)), false);
  assert.deepEqual([...income, ...expenses].sort(), all.map((item) => item.id).sort());
  assert.deepEqual(income, ["t1", "t3"]);
  assert.deepEqual(expenses, ["t2", "t4"]);
});

test("unit: filterTransactions returns a new array and does not mutate input", () => {
  const { context } = createApp();
  const { filterTransactions } = context.__appTest;
  const all = mixedTransactions();
  const snapshot = JSON.stringify(all);

  for (const key of ["all", "income", "expenses"]) {
    const result = filterTransactions(all, key);
    assert.notEqual(result, all);
    assert.equal(JSON.stringify(all), snapshot);
  }
});

test("unit: filterTransactions falls back to All for unknown or inherited keys", () => {
  const { context } = createApp();
  const { filterTransactions } = context.__appTest;
  const all = mixedTransactions();

  for (const key of ["constructor", "toString", "__proto__", "", "bogus", undefined, null, 5]) {
    assert.equal(
      Array.from(filterTransactions(all, key), (item) => item.id).join(","),
      "t1,t2,t3,t4",
      `key ${String(key)} should fall back to All`,
    );
  }
});

test("integration: filter defaults to All and shows every transaction", () => {
  const { elements } = createApp(seedStorage(mixedTransactions()));

  assert.equal(elements["history-filter"].value, "all");
  assert.equal(elements["history-filter"].disabled, false);
  assert.deepEqual(renderedTypes(elements), [
    "Money Received",
    "Expense",
    "Money Received",
    "Expense",
  ]);
  assert.equal(elements["filter-status"].textContent, "");
});

test("integration: Income and Expenses show only matching transactions; All restores the list", () => {
  const { elements } = createApp(seedStorage(mixedTransactions()));
  const original = renderedText(elements);

  selectFilter(elements, "income");
  assert.deepEqual(renderedTypes(elements), ["Money Received", "Money Received"]);
  selectFilter(elements, "expenses");
  assert.deepEqual(renderedTypes(elements), ["Expense", "Expense"]);
  selectFilter(elements, "all");
  assert.equal(renderedTypes(elements).length, 4);
  assert.equal(renderedText(elements), original);
  for (let i = 0; i < 3; i += 1) {
    selectFilter(elements, "income");
    selectFilter(elements, "all");
  }
  assert.equal(renderedText(elements), original);
});

test("integration: empty store shows only the no-transactions message under every filter", () => {
  const { elements } = createApp(createStorage());

  assert.equal(elements["empty-state"].hidden, false);
  assert.equal(elements["filter-empty-state"].hidden, true);
  assert.equal(elements["history-filter"].disabled, false);
  for (const key of ["income", "expenses", "all"]) {
    selectFilter(elements, key);
    assert.equal(elements["empty-state"].hidden, false, key);
    assert.equal(elements["filter-empty-state"].hidden, true, key);
  }
});

test("integration: no matches shows the filter-specific empty message", () => {
  const onlyExpenses = createApp(seedStorage([makeTx("e1", "Expense", 500)]));
  selectFilter(onlyExpenses.elements, "income");
  assert.equal(onlyExpenses.elements["filter-empty-state"].hidden, false);
  assert.equal(
    onlyExpenses.elements["filter-empty-state"].textContent,
    "No income transactions found.",
  );
  assert.equal(onlyExpenses.elements["empty-state"].hidden, true);
  assert.deepEqual(renderedTypes(onlyExpenses.elements), []);
  selectFilter(onlyExpenses.elements, "all");
  assert.equal(onlyExpenses.elements["filter-empty-state"].hidden, true);

  const onlyIncome = createApp(seedStorage([makeTx("i1", "Money Received", 500)]));
  selectFilter(onlyIncome.elements, "expenses");
  assert.equal(
    onlyIncome.elements["filter-empty-state"].textContent,
    "No expense transactions found.",
  );
  assert.equal(onlyIncome.elements["filter-empty-state"].hidden, false);
  assert.equal(onlyIncome.elements["empty-state"].hidden, true);
});

test("integration: filter status text follows the result and changes on every change", () => {
  const { elements } = createApp(seedStorage(mixedTransactions()));
  selectFilter(elements, "income");
  assert.equal(elements["filter-status"].textContent, "Showing income transactions.");
  selectFilter(elements, "expenses");
  assert.equal(elements["filter-status"].textContent, "Showing expense transactions.");
  selectFilter(elements, "all");
  assert.equal(elements["filter-status"].textContent, "Showing all transactions.");

  const onlyExpenses = createApp(seedStorage([makeTx("e1", "Expense", 500)]));
  selectFilter(onlyExpenses.elements, "income");
  const first = onlyExpenses.elements["filter-status"].textContent;
  assert.equal(first, "No income transactions found.");
  selectFilter(onlyExpenses.elements, "all");
  selectFilter(onlyExpenses.elements, "income");
  assert.equal(onlyExpenses.elements["filter-status"].textContent, first);

  const empty = createApp(createStorage());
  selectFilter(empty.elements, "income");
  const incomeStatus = empty.elements["filter-status"].textContent;
  selectFilter(empty.elements, "expenses");
  assert.notEqual(empty.elements["filter-status"].textContent, incomeStatus);
});

test("integration: balance and storage are unchanged by filter changes", () => {
  const storage = seedStorage(mixedTransactions());
  const before = storage.values.get("transactions");
  const { elements } = createApp(storage);
  const balance = elements["balance-amount"].textContent;
  assert.equal(balance, "₹160.00");

  for (const key of ["income", "expenses", "all", "income"]) {
    selectFilter(elements, key);
    assert.equal(elements["balance-amount"].textContent, balance, key);
    assert.equal(elements["balance-amount"].hidden, false);
    assert.equal(storage.values.get("transactions"), before, key);
  }
});

test("integration: adding under an active filter keeps the filter and balance includes the item", () => {
  const storage = seedStorage(mixedTransactions());
  const { elements } = createApp(storage);
  selectFilter(elements, "income");
  const status = elements["filter-status"].textContent;

  elements["transaction-type"].value = "Expense";
  elements["transaction-amount"].value = "5.00";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-form"].dispatch("submit");

  assert.equal(elements["history-filter"].value, "income");
  assert.deepEqual(renderedTypes(elements), ["Money Received", "Money Received"]);
  assert.equal(elements["balance-amount"].textContent, "₹155.00");
  assert.equal(transactionsFrom(storage).length, 5);
  assert.equal(elements["save-status"].textContent, "Transaction added.");
  assert.equal(elements["filter-status"].textContent, status);

  elements["transaction-type"].value = "Money Received";
  elements["transaction-amount"].value = "1.00";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-form"].dispatch("submit");
  assert.equal(renderedTypes(elements).length, 3);
  assert.equal(elements["balance-amount"].textContent, "₹156.00");

  selectFilter(elements, "all");
  assert.equal(renderedTypes(elements).length, 6);
  assert.equal(elements["balance-amount"].textContent, "₹156.00");
});

test("integration: markup-like notes render as text under every filter", () => {
  const noteValue = "<img src=x onerror=alert(1)>";
  const { elements } = createApp(
    seedStorage([
      makeTx("m1", "Money Received", 100, noteValue),
      makeTx("m2", "Expense", 100, noteValue),
    ]),
  );

  for (const key of ["all", "income", "expenses"]) {
    selectFilter(elements, key);
    assert.equal(renderedText(elements).includes(noteValue), true, key);
    assert.equal(collectTagNames(elements["transaction-history"]).includes("img"), false, key);
  }
});

test("integration: legacy-migrated expenses appear under Expenses only", () => {
  const { elements } = createApp(
    createStorage({ expenses: JSON.stringify([{ title: "Old", amount: 10 }]) }),
  );

  selectFilter(elements, "expenses");
  assert.deepEqual(renderedTypes(elements), ["Expense"]);
  selectFilter(elements, "income");
  assert.deepEqual(renderedTypes(elements), []);
  assert.equal(elements["filter-empty-state"].hidden, false);
});

test("integration: load failure disables the filter and retry restores it using the active filter", () => {
  const options = { failReads: false };
  const storage = seedStorage(mixedTransactions(), options);
  const { elements } = createApp(storage);
  selectFilter(elements, "expenses");
  assert.notEqual(elements["filter-status"].textContent, "");

  options.failReads = true;
  elements["retry-load"].dispatch("click");
  assert.equal(elements["history-filter"].disabled, true);
  assert.equal(elements["filter-status"].textContent, "");
  assert.equal(elements["filter-empty-state"].hidden, true);
  assert.equal(elements["empty-state"].hidden, true);

  options.failReads = false;
  elements["retry-load"].dispatch("click");
  assert.equal(elements["history-filter"].disabled, false);
  assert.equal(elements["history-filter"].value, "expenses");
  assert.deepEqual(renderedTypes(elements), ["Expense", "Expense"]);
  assert.equal(elements["filter-error"].className.includes("hide"), true);
});

test("integration: initial load failure disables the filter and ignores change events", () => {
  const { elements } = createApp(createStorage({ transactions: "{bad json" }));

  assert.equal(elements["history-filter"].disabled, true);
  assert.equal(elements["filter-empty-state"].hidden, true);
  selectFilter(elements, "income");
  assert.deepEqual(renderedTypes(elements), []);
  assert.equal(elements["filter-status"].textContent, "");
  assert.equal(elements["filter-empty-state"].hidden, true);
});

test("integration: unknown select value falls back to All and resets the control", () => {
  const { elements } = createApp(seedStorage(mixedTransactions()));
  selectFilter(elements, "income");
  selectFilter(elements, "constructor");

  assert.equal(elements["history-filter"].value, "all");
  assert.equal(renderedTypes(elements).length, 4);
  assert.equal(elements["filter-status"].textContent, "Showing all transactions.");
});

test("integration: a render failure in the change handler rolls back and shows #filter-error", () => {
  const { context, elements } = createApp(seedStorage(mixedTransactions()));
  selectFilter(elements, "income");
  const listBefore = elements["transaction-history"].children[0];

  const originalCreateElement = context.document.createElement;
  context.document.createElement = () => {
    throw new Error("render boom");
  };
  selectFilter(elements, "expenses");
  context.document.createElement = originalCreateElement;

  assert.equal(elements["history-filter"].value, "income");
  assert.equal(elements["filter-error"].className.includes("hide"), false);
  assert.notEqual(elements["filter-error"].textContent, "");
  assert.equal(elements["transaction-history"].children[0], listBefore);
  assert.deepEqual(renderedTypes(elements), ["Money Received", "Money Received"]);

  selectFilter(elements, "expenses");
  assert.equal(elements["filter-error"].textContent, "");
  assert.equal(elements["filter-error"].className.includes("hide"), true);
  assert.deepEqual(renderedTypes(elements), ["Expense", "Expense"]);
});

test("integration: index.html filter control markup and accessibility wiring", () => {
  assert.match(htmlSource, /<label\b[^>]*for="history-filter"[^>]*>\s*Filter by type\s*<\/label>/);
  const select = /<select\b[^>]*id="history-filter"[^>]*>([\s\S]*?)<\/select>/.exec(htmlSource);
  assert.ok(select, "missing #history-filter select");
  assert.match(select[0], /autocomplete="off"/);
  const options = [...select[1].matchAll(/<option\b([^>]*)>\s*([^<]*?)\s*<\/option>/g)].map(
    (match) => ({
      value: /value="([^"]*)"/.exec(match[1])[1],
      selected: /\bselected\b/.test(match[1]),
      label: match[2],
    }),
  );
  assert.deepEqual(options, [
    { value: "all", selected: true, label: "All" },
    { value: "income", selected: false, label: "Income" },
    { value: "expenses", selected: false, label: "Expenses" },
  ]);

  const formStart = htmlSource.indexOf('<form id="transaction-form"');
  const formEnd = htmlSource.indexOf("</form>");
  const selectIndex = htmlSource.indexOf('id="history-filter"');
  assert.equal(formStart >= 0 && formEnd > formStart, true);
  assert.equal(selectIndex > formEnd, true, "filter must be outside the form");

  assert.match(htmlSource, /<p\b[^>]*id="filter-status"[^>]*role="status"/);
  const status = /<p\b[^>]*id="filter-status"[^>]*>/.exec(htmlSource)[0];
  assert.doesNotMatch(status, /\shidden[\s>=]/);
  assert.doesNotMatch(status, /class="[^"]*\bhide\b/);
  assert.match(htmlSource, /<p\b[^>]*id="filter-error"[^>]*role="alert"/);
  assert.match(htmlSource, /<p\b[^>]*id="filter-empty-state"[^>]*\bhidden\b/);
  assert.match(htmlSource, /<div\b[^>]*id="transaction-history"[^>]*aria-live="polite"/);
  assert.match(
    htmlSource,
    /<p id="empty-state" hidden>\s*No transactions yet\. Add one to get started\.\s*<\/p>/,
  );
});

test("static: styles.css keeps filter empty state and status free of display rules", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));

  for (const rule of rules) {
    if (/#filter-empty-state|#filter-status/.test(rule.selector)) {
      assert.doesNotMatch(rule.body, /\bdisplay\s*:/, rule.selector);
    }
  }
  const visuallyHidden = rules.find((rule) => rule.selector === ".visually-hidden");
  assert.ok(visuallyHidden, "missing .visually-hidden");
  assert.match(visuallyHidden.body, /clip\s*:/);
  assert.doesNotMatch(visuallyHidden.body, /display\s*:\s*none|visibility\s*:\s*hidden/);
  assert.ok(rules.some((rule) => rule.selector === ".field select:disabled"));
});
