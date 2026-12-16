import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mergeMany, UpdateQueue } from "./merge";

/** Updates from several people, as a server receives them: map sets, text and deletions. */
function updates(count: number): Uint8Array[] {
  const all: Uint8Array[] = [];
  const docs = [1, 2, 3].map((clientID) => {
    const doc = new Y.Doc();
    doc.clientID = clientID;
    doc.on("update", (update: Uint8Array) => all.push(update));
    return doc;
  });
  for (let i = 0; i < count; i++) {
    const doc = docs[i % docs.length] as Y.Doc;
    if (i % 7 === 0) doc.getText("t").insert(0, String(i % 10));
    else if (i % 11 === 0) doc.getMap("m").delete(`k${i % 5}`);
    else doc.getMap("m").set(`k${i % 5}`, i);
  }
  return all;
}

const contentOf = (update: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return JSON.stringify({ m: doc.getMap("m").toJSON(), t: doc.getText("t").toString() });
};

describe("mergeMany", () => {
  it("merges the same as Y.mergeUpdates, in groups", () => {
    for (const count of [1, 2, 31, 32, 33, 1000, 1500]) {
      const all = updates(count);
      expect(contentOf(mergeMany(all))).toBe(contentOf(Y.mergeUpdates(all)));
    }
  });
});

describe("UpdateQueue", () => {
  it("gives back everything pushed, merged, and counts it", () => {
    const all = updates(2000);
    const queue = new UpdateQueue();
    for (const update of all) queue.push(update);
    expect(queue.size).toBe(all.length);
    expect(queue.bytes).toBe(all.reduce((sum, u) => sum + u.length, 0));
    const taken = queue.take();
    expect(taken?.count).toBe(all.length);
    expect(contentOf(taken?.update as Uint8Array)).toBe(contentOf(Y.mergeUpdates(all)));
    expect(queue.size).toBe(0);
    expect(queue.take()).toBeNull();
  });

  it("keeps what couldn't be written along with what came since", () => {
    const all = updates(300);
    const queue = new UpdateQueue();
    for (const update of all.slice(0, 200)) queue.push(update);
    const failed = queue.take();
    for (const update of all.slice(200)) queue.push(update);
    queue.restore(failed as NonNullable<typeof failed>);
    expect(queue.size).toBe(all.length);
    expect(contentOf(queue.take()?.update as Uint8Array)).toBe(contentOf(Y.mergeUpdates(all)));
  });
});
