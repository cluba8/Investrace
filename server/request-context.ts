import { AsyncLocalStorage } from "node:async_hooks";
import { SQL, sql } from "drizzle-orm";
import type { RequestIdentity } from "./auth";
import type { AppDatabase } from "./db";

export type InvestraceRequestContext = {
  identity: RequestIdentity;
  db: AppDatabase;
};

export class RequestContextStore {
  private readonly storage = new AsyncLocalStorage<InvestraceRequestContext>();

  constructor(
    private readonly fallback: InvestraceRequestContext,
  ) {}

  run<T>(context: InvestraceRequestContext, callback: () => T) {
    return this.storage.run(context, callback);
  }

  current() {
    return this.storage.getStore() ?? this.fallback;
  }

  currentIdentity() {
    return this.current().identity;
  }

  databaseProxy(): AppDatabase {
    return new Proxy(this.fallback.db as object, {
      get: (_target, property) => {
        const database = this.current().db as unknown as Record<PropertyKey, unknown>;
        const value = database[property];
        return typeof value === "function" ? value.bind(database) : value;
      },
    }) as AppDatabase;
  }

  dynamicOwner(): string {
    const ownerWrapper = {
      getSQL: () => sql`${this.currentIdentity().ownerId}`,
    };
    const dynamic = new SQL([ownerWrapper]) as SQL & {
      [Symbol.toPrimitive]?: () => string;
      toString?: () => string;
    };
    dynamic[Symbol.toPrimitive] = () => this.currentIdentity().ownerId;
    dynamic.toString = () => this.currentIdentity().ownerId;
    return dynamic as unknown as string;
  }
}
