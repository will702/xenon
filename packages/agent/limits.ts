/** Caps for one run. The last reply can pass the token and cost caps, because
 * its size is only known once it arrives. */
export const limits = { requests: 16, calls: 80, tokens: 400_000, cost: 1, output: 16_000 };
