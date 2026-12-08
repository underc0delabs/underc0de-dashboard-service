/**
 * Aviso de "puede haber cambiado lo que muestra la credencial en Wallet".
 *
 * Lo llaman los repositorios al editar usuarios (nombre, is_pro…), planes de
 * suscripción (FREE/PRO) y el código de compartir (QR). No importa nada del
 * módulo wallet para no crear ciclos: el módulo registra el listener al iniciar.
 *
 * Los avisos se agrupan por usuario (DEBOUNCE_MS) porque un mismo flujo suele
 * editar varias veces seguidas; el listener recalcula la huella del pase y solo
 * notifica a los dispositivos si de verdad cambió algo.
 */
type Listener = (userId: number) => Promise<void>;

const DEBOUNCE_MS = 3000;
let listener: Listener | null = null;
const pending = new Map<number, ReturnType<typeof setTimeout>>();

export const setWalletPassChangeListener = (fn: Listener | null): void => {
  listener = fn;
};

export const notifyWalletPassMaybeChanged = (userId: unknown): void => {
  if (!listener) return;
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return;
  const previous = pending.get(id);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    pending.delete(id);
    listener?.(id).catch((error) =>
      console.error("[wallet] No se pudo actualizar el pase:", (error as Error)?.message)
    );
  }, DEBOUNCE_MS);
  // No retener el proceso (tests, apagado) por un aviso pendiente.
  (timer as any).unref?.();
  pending.set(id, timer);
};
