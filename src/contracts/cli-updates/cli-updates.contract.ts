import { z } from "zod";
import { route } from "#contracts/environment-connection/environment-route.contract.ts";

export const CliUpdatesApi = {
  available: route("CliUpdateAvailable", {
    success: z.object({ version: z.string() }).nullable(),
  }),
};
