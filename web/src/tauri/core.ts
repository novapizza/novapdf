// The browser stand-in for @tauri-apps/api/core: `invoke` runs the web host's
// command of that name (web/src/host/commands.ts), with the arguments the UI
// sends the desktop app. A failure rejects with a message, as Tauri's does.

import { commands } from "../host/commands";

export async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const command = (commands as Record<string, (args: Record<string, unknown>) => unknown>)[cmd];
  if (!command) throw `${cmd} is not available in the web version.`;
  try {
    return (await command(args)) as T;
  } catch (e) {
    throw typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
  }
}
