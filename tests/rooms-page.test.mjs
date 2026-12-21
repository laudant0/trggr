import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = (await readFile(new URL("../rooms.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export async function", "async function");

class Element {
  constructor() {
    this.children = [];
    this.listeners = {};
    this.textContent = "";
    this.hidden = false;
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  click() { return this.listeners.click?.(); }
}

function runRooms({ getBackend, isBackendConfigured = () => true }) {
  const grid = new Element();
  const document = {
    querySelector: () => grid,
    createElement: () => new Element(),
    body: new Element()
  };
  runInNewContext(source, {
    document, window: {},
    console: { error() {} },
    getBackend, isBackendConfigured,
    renderExpandableList() {}
  });
  return grid;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("room list failures offer a retry instead of leaving the loading state", async () => {
  let attempts = 0;
  const backend = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "member" } } } }) },
    rpc: async () => ({ data: [] })
  };
  const grid = runRooms({
    getBackend: async () => {
      attempts++;
      if (attempts === 1) throw new Error("Network unavailable");
      return backend;
    }
  });
  await settle();
  assert.match(grid.children[0].textContent, /couldn't connect/);
  assert.equal(grid.children[1].textContent, "Try again");
  await grid.children[1].click();
  await settle();
  assert.match(grid.children[0].textContent, /No rooms open/);
  assert.equal(attempts, 2);
});

test("signed-out visitors get a direct sign-in link to return to Rooms", async () => {
  const grid = runRooms({
    getBackend: async () => ({ auth: { getSession: async () => ({ data: { session: null } }) } })
  });
  await settle();
  assert.match(grid.children[0].textContent, /Sign in to see and join/);
  assert.equal(grid.children[1].href, "login.html?next=community.html%23rooms");
});
