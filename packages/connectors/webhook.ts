import type { Connector, Event, Options } from "./types.ts";
/** A plain webhook gets the event as it is. B5 signs and sends it. */
export const webhook = (_: Options = {}): Connector => ({
  message: (e: Event) => ({ ...e }),
});
