/**
 * Live relays keyed by media-grant id, NOT by call id.
 *
 * A transfer reuses the call id with a fresh grant and a fresh application leg.
 * Keying by call id would attach the new Asterisk leg to the previous relay (and
 * the previous bot), and tearing the previous leg down would then kill the new one. Keying by
 * grant keeps the two legs independent; only a reconnect that presents the same
 * grant may reattach to an existing relay.
 */
export interface Reattachable {
  canReattach(): boolean;
  dispose(): void;
}

export class RelayRegistry<T extends Reattachable> {
  private readonly byGrant = new Map<string, T>();

  get(grantId: string): T | undefined {
    return this.byGrant.get(grantId);
  }

  set(grantId: string, relay: T): void {
    this.byGrant.set(grantId, relay);
  }

  /** Remove only when `relay` is still the registered one (a newer relay may have replaced it). */
  delete(grantId: string, relay?: T): void {
    if (!relay || this.byGrant.get(grantId) === relay)
      this.byGrant.delete(grantId);
  }

  values(): IterableIterator<T> {
    return this.byGrant.values();
  }

  get size(): number {
    return this.byGrant.size;
  }
}
