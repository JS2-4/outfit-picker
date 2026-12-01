/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai from "../ai.js";
import type * as analyze from "../analyze.js";
import type * as analyzeOutfit from "../analyzeOutfit.js";
import type * as backup from "../backup.js";
import type * as device from "../device.js";
import type * as enhance from "../enhance.js";
import type * as fitMath from "../fitMath.js";
import type * as items from "../items.js";
import type * as migrations from "../migrations.js";
import type * as outfits from "../outfits.js";
import type * as sizing from "../sizing.js";
import type * as sizingRead from "../sizingRead.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ai: typeof ai;
  analyze: typeof analyze;
  analyzeOutfit: typeof analyzeOutfit;
  backup: typeof backup;
  device: typeof device;
  enhance: typeof enhance;
  fitMath: typeof fitMath;
  items: typeof items;
  migrations: typeof migrations;
  outfits: typeof outfits;
  sizing: typeof sizing;
  sizingRead: typeof sizingRead;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
