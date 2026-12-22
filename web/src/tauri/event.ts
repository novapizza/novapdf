// The browser stand-in for @tauri-apps/api/event: events the web host emits
// (dropped files, drag hover) reach the UI's `listen` calls as Tauri's would.

export interface Event<T> {
  event: string;
  id: number;
  payload: T;
}

export type EventCallback<T> = (event: Event<T>) => void;
export type UnlistenFn = () => void;

const handlers = new Map<string, Set<EventCallback<unknown>>>();
let nextId = 1;

export async function listen<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  let set = handlers.get(event);
  if (!set) handlers.set(event, (set = new Set()));
  const h = handler as EventCallback<unknown>;
  set.add(h);
  return () => {
    set.delete(h);
  };
}

export async function emit<T>(event: string, payload?: T): Promise<void> {
  for (const h of [...(handlers.get(event) ?? [])]) h({ event, id: nextId++, payload });
}
