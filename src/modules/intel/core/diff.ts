/**
 * Diferencia por líneas (LCS) para mostrar el antes/después de un cambio. Igual que
 * intel_diff_lineas(): devuelve [[tipo, línea], …] con tipo " " (igual), "-" (sale) o "+" (entra).
 * Si las dos versiones son muy largas (n·m > 250 000) no calcula la LCS: todo lo viejo sale y
 * todo lo nuevo entra.
 */
export type LineaDiff = [" " | "-" | "+", string];

export const DIFF_MAX_CELDAS = 250_000;

export const diffLineas = (a: string, b: string): LineaDiff[] => {
  const x = a.split("\n");
  const y = b.split("\n");
  const n = x.length;
  const m = y.length;
  if (n * m > DIFF_MAX_CELDAS) {
    return [...x.map((l): LineaDiff => ["-", l]), ...y.map((l): LineaDiff => ["+", l])];
  }
  const ancho = m + 1;
  const L = new Int32Array((n + 1) * ancho);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * ancho + j] = x[i] === y[j] ? L[(i + 1) * ancho + j + 1] + 1 : Math.max(L[(i + 1) * ancho + j], L[i * ancho + j + 1]);
    }
  }
  const out: LineaDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push([" ", x[i]]);
      i++;
      j++;
    } else if (L[(i + 1) * ancho + j] >= L[i * ancho + j + 1]) {
      out.push(["-", x[i++]]);
    } else {
      out.push(["+", y[j++]]);
    }
  }
  while (i < n) out.push(["-", x[i++]]);
  while (j < m) out.push(["+", y[j++]]);
  return out;
};
