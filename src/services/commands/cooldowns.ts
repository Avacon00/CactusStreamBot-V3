import { setBounded } from "@/lib/bounded-map";

type Run = { at: number; expires: number };

/** Eine Tabelle für Chat- und Aktionsbefehle. Die Policy benötigt nur den aktuellen Nutzer. */
export function createCooldowns() {
  const commands = new Map<string, Map<string, Run>>();

  function remove(id: string, users: Map<string, Run>, user: string) {
    users.delete(user);
    if (!users.size) commands.delete(id);
  }

  return {
    remember(id: string, user: string, at: number, seconds: number) {
      if (seconds <= 0) {
        commands.delete(id);
        return;
      }
      const users = commands.get(id) ?? new Map<string, Run>();
      setBounded(users, user, { at, expires: at + seconds * 1000 }, 5000);
      commands.set(id, users);
    },

    snapshot(id: string, user: string, now: number): Record<string, number> {
      const users = commands.get(id);
      const run = users?.get(user);
      if (users && run) {
        if (now < run.expires) return { [user]: run.at };
        remove(id, users, user);
      }
      return {};
    },

    prune(now: number, existing: ReadonlySet<string>) {
      for (const [id, users] of commands) {
        if (!id.startsWith("builtin:") && !existing.has(id)) {
          commands.delete(id);
          continue;
        }
        for (const [user, run] of users) {
          if (run.expires <= now) remove(id, users, user);
        }
      }
    },
  };
}
