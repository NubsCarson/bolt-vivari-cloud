import { expect, test } from "vitest";
import { openShop, type Shop } from "./shop.ts";

export const PROBLEM = "PROBLEM:";

export function knownProblem(
  name: string,
  body: (shop: Shop) => Promise<void>,
  env: Readonly<Record<string, string>> = {},
): void {
  test(name, async () => {
    const shop = await openShop(env);
    let seen: unknown = null;
    try {
      await body(shop);
    } catch (error) {
      seen = error;
    } finally {
      await shop.close();
    }
    expect(shop.blocked).toEqual([]);
    if (seen && process.env.SHOW_PROBLEMS === "1") {
      throw seen;
    }
    expect(
      seen instanceof Error ? seen.message : "This problem is gone: make this a normal test",
    ).toContain(PROBLEM);
  });
}
