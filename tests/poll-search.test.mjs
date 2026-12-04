import { test } from "node:test";
import { strict as assert } from "node:assert";
import { matchesPollSearch } from "../poll-search.mjs";

const poll = { question: "What's for dinner?", category: "Food", creator: "Maya", choices: ["Pasta", "Sushi"] };

test("search finds questions, topics, creators and answer choices", () => {
  for (const query of ["DINNER", "food", "maya", "sushi", "pasta food"]) {
    assert.equal(matchesPollSearch(poll, query), true, query);
  }
});

test("all search terms must match and blank search includes every poll", () => {
  assert.equal(matchesPollSearch(poll, "sushi pizza"), false);
  assert.equal(matchesPollSearch(poll, "  "), true);
  assert.equal(matchesPollSearch({ question: "Hello" }, "hello"), true);
});
