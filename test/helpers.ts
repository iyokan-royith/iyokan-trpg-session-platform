import { Room } from '../src/core/index.ts';
import type { DiceOutcome, DiceRoller, RoomDeps } from '../src/core/index.ts';

export class FakeDice implements DiceRoller {
  calls: Array<[string, string]> = [];
  roll(system: string, command: string): DiceOutcome | null {
    this.calls.push([system, command]);
    const m = /^(\d+)D(\d+)$/i.exec(command.trim());
    if (!m) return null;
    return { result: `(${command}) > 7`, success: true, rands: [{ kind: 'normal', sides: Number(m[2]), value: 7 }] };
  }
}

export function makeDeps(extra: Partial<RoomDeps> = {}) {
  let n = 0;
  let t = 1_000;
  const dice = new FakeDice();
  const deps: RoomDeps = {
    clock: { now: () => (t += 10) },
    ids: { next: () => `id${++n}` },
    dice,
    ...extra,
  };
  return { deps, dice };
}

export function setup(extra: Partial<RoomDeps> = {}) {
  const { deps, dice } = makeDeps(extra);
  const room = new Room(deps, { id: 'r1', name: 'test', system: 'Cthulhu7th' });
  const gm = room.join({ role: 'gm', name: 'GM' }).participant;
  const pl = room.join({ role: 'pl', name: 'PL' }).participant;
  const sp = room.join({ role: 'spectator', name: 'Spec' }).participant;
  return { room, dice, gm, pl, sp, tab: room.exportState().tabs[0]!.id };
}
