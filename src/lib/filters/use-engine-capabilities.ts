// SPDX-License-Identifier: Apache-2.0

import React from "react";
import { api } from "../../api";
import { useApi } from "../useApi";
import {
  type EngineCapabilities,
  latestEngineCapabilities,
  loadEngineCapabilities,
  subscribeEngineCapabilities,
} from "./engine-capabilities";

/**
 * Capabilities of the connected engine (conservative baseline until known).
 * Follows every check, including the ones made by the list loaders, so the
 * filter panel and the list never disagree after a failed check recovers.
 */
export function useEngineCapabilities(): EngineCapabilities {
  useApi(loadEngineCapabilities, [api.config().baseUrl]);
  return React.useSyncExternalStore(subscribeEngineCapabilities, latestEngineCapabilities);
}
