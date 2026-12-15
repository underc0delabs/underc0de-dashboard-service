import { EventEmitter } from "node:events";

/**
 * Eventos de dominio en proceso. Los módulos que cambian estado (sorteos, comercios)
 * emiten acá sin conocer a quien escucha (hoy: notificaciones push). Los listeners
 * corren después de la respuesta y sus errores se loguean: nunca rompen la acción
 * que emitió el evento.
 */
export type DomainEvent =
  | { type: "raffle.published"; raffleId: string }
  | {
      type: "raffle.drawn";
      raffleId: string;
      winnerUserId: number;
      drawNumber: number;
      redraw: boolean;
    }
  | { type: "merchant.activated"; merchantId: string | number }
  /** Solicitud de amistad nueva (requester → addressee). */
  | { type: "friend.requested"; requesterId: number; addresseeId: number }
  /** El addressee aceptó la solicitud del requester. */
  | { type: "friend.accepted"; requesterId: number; addresseeId: number };

type Listener = (event: DomainEvent) => unknown | Promise<unknown>;

const emitter = new EventEmitter();
emitter.setMaxListeners(20);
const CHANNEL = "domain-event";

export const emitDomainEvent = (event: DomainEvent): void => {
  emitter.emit(CHANNEL, event);
};

export const onDomainEvent = (listener: Listener): (() => void) => {
  const wrapped = (event: DomainEvent) => {
    setImmediate(() => {
      Promise.resolve()
        .then(() => listener(event))
        .catch((error) => {
          console.error(`[DOMAIN EVENT] ${event.type} listener falló:`, error);
        });
    });
  };
  emitter.on(CHANNEL, wrapped);
  return () => emitter.off(CHANNEL, wrapped);
};
