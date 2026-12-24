import { z } from "zod";
/** No Node imports: the server checks probes with this too. */
export const at = z.string().regex(/^\/(?!\/)[\x21-\x7e]{0,500}$/);
/** For a finding, a page and what it must answer once the problem is gone. Also for probes set from the web. */
export const probe = z.strictObject({
  path: at, status: z.number().int().min(100).max(599).optional(), absent: z.string().min(1).max(200).optional(), present: z.string().min(1).max(200).optional(),
}).refine((p) => p.status || p.absent || p.present, "Say what the page must answer");
export const probeId = z.string().min(1).max(50);
/** Probes per project, from projects.json and the web together. */
export const mostProbes = 20;
