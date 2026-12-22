import type { GatewayEventFrame } from "./gateway.ts";

// One connection, one bus (spec 9.5). The connection layer hands every `event` frame to `emit`;
// each store handles the events it registered for, in registration order.

export type EventHandler<TPayload = unknown> = (
  payload: TPayload,
  frame: GatewayEventFrame,
) => void;

export type Unsubscribe = () => void;

export type EventBus = {
  /** Registers `handler` for `event`; returns the function that removes it again. */
  on<TPayload = unknown>(event: string, handler: EventHandler<TPayload>): Unsubscribe;
  /** Calls the handlers of `frame.event` in registration order. */
  emit(frame: GatewayEventFrame): void;
  handlerCount(event: string): number;
};

export function createEventBus(): EventBus {
  const handlers = new Map<string, EventHandler[]>();
  return {
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      // oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- the cast bridges variance (TPayload into the unknown-keyed map), it is not a default re-statement
      list.push(handler as EventHandler<unknown>);
      handlers.set(event, list);
      return () => {
        const current = handlers.get(event);
        if (!current) {
          return;
        }
        // oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- variance bridge, see the push above
        const index = current.indexOf(handler as EventHandler<unknown>);
        if (index >= 0) {
          current.splice(index, 1);
        }
        if (current.length === 0) {
          handlers.delete(event);
        }
      };
    },
    emit(frame) {
      const list = handlers.get(frame.event);
      if (!list) {
        return;
      }
      // A snapshot: a handler may subscribe or unsubscribe while the frame is being delivered.
      for (const handler of list.slice()) {
        try {
          handler(frame.payload, frame);
        } catch (error) {
          // One store's failure must not stop the others from seeing the frame.
          console.error("[event-bus] handler error:", frame.event, error);
        }
      }
    },
    handlerCount(event) {
      return handlers.get(event)?.length ?? 0;
    },
  };
}

export const gatewayEventBus = createEventBus();
