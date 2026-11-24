import { RelayRegistry } from "../src/registry.js";

class FakeRelay {
  disposed = false;
  constructor(private readonly reattachable = true) {}
  canReattach() {
    return this.reattachable;
  }
  dispose() {
    this.disposed = true;
  }
}

describe("relay registry", () => {
  it("keys by grant so a transfer (same call, new grant) gets its own relay", () => {
    const registry = new RelayRegistry<FakeRelay>();
    const oldRelay = new FakeRelay();
    const newRelay = new FakeRelay();

    registry.set("grant-old", oldRelay);
    expect(registry.get("grant-new")).toBeUndefined();

    registry.set("grant-new", newRelay);
    expect(registry.size).toBe(2);
    expect(registry.get("grant-old")).toBe(oldRelay);
    expect(registry.get("grant-new")).toBe(newRelay);
  });

  it("does not let the old leg's teardown remove the new relay", () => {
    const registry = new RelayRegistry<FakeRelay>();
    const oldRelay = new FakeRelay();
    const newRelay = new FakeRelay();
    registry.set("grant-old", oldRelay);
    registry.set("grant-new", newRelay);

    registry.delete("grant-old", oldRelay);

    expect(registry.get("grant-old")).toBeUndefined();
    expect(registry.get("grant-new")).toBe(newRelay);
  });

  it("only replaces the entry when the same grant reconnects", () => {
    const registry = new RelayRegistry<FakeRelay>();
    const first = new FakeRelay();
    const replacement = new FakeRelay();
    registry.set("grant-1", first);
    registry.set("grant-1", replacement);

    expect(registry.size).toBe(1);
    expect(registry.get("grant-1")).toBe(replacement);
  });
});
