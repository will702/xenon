import { memo, useMemo } from "react";

const bytes = (hash: string) =>
  Array.from({ length: 32 }, (_, i) => parseInt(hash.slice(i * 2, i * 2 + 2), 16));

/** Rosette bands, as on a banknote. Every parameter is read from the hash. */
function bands(hash: string, fine: boolean) {
  const b = bytes(hash);
  let outer = 98;
  return Array.from({ length: fine ? 4 : 2 }, (_, k) => {
    const at = (i: number) => b[(k * 8 + i) % 32];
    const depth = (fine ? 15 : 30) + (at(0) % 12),
      petals = (fine ? 7 : 4) + (at(1) % (fine ? 12 : 6)),
      ripple = petals * (2 + (at(2) % 2)),
      weight = 0.16 + (at(3) / 255) * 0.3,
      copies = fine ? 4 + (at(4) % 3) : 2,
      turn = (at(5) / 255) * Math.PI * 2,
      steps = fine ? 360 : 90,
      middle = outer - depth / 2;
    let d = "";
    for (let c = 0; c < copies; c++) {
      const shift = (c / copies) * Math.PI * 2;
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * Math.PI * 2;
        const wave =
          (1 - weight) * Math.sin(petals * t + shift + turn) +
          weight * Math.sin(ripple * t - shift);
        const r = middle + (depth / 2) * wave;
        d +=
          (i ? "L" : "M") +
          (r * Math.cos(t)).toFixed(1) +
          " " +
          (r * Math.sin(t)).toFixed(1);
      }
      d += "Z";
    }
    outer -= depth * (fine ? 0.92 : 1);
    return d;
  });
}

export const Seal = memo(function Seal({
  hash,
  large = false,
  label,
}: {
  hash: string;
  large?: boolean;
  label?: string;
}) {
  const paths = useMemo(() => bands(hash, large), [hash, large]);
  return (
    <svg
      className={large ? "seal seal-large" : "seal"}
      viewBox="-100 -100 200 200"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {paths.map((d, i) => (
        <path key={i + d.slice(0, 24)} className={"band band-" + i} d={d} />
      ))}
    </svg>
  );
});
