import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import type { MapState } from '../shared/protocol.js';
import { OFFICE_MAP, checkCustomMaps, isMapChoice, planOf, type CustomMap, type MapPlan } from '../shared/maps/index.js';

/** The most custom maps read, and the biggest file that's read as one. */
const MAX_FILES = 24;
const MAX_BYTES = 256 * 1024;

interface Saved {
  pick: string;
  by: string;
  at: number;
}

/**
 * The building's map (the office, the castle, or one of your own), picked in ⚙️ Settings by anyone
 * and kept in .agent-office/map.json. Everyone's on the same one. Maps of your own are JSON files in
 * .agent-office/maps/ (see docs/maps.md), read again whenever someone looks at the list.
 */
export class Maps {
  private saved?: Saved;
  private file: string;
  private dir: string;
  private custom: CustomMap[] = [];
  /** What the folder looked like when it was last read: each file's name, size and mtime. */
  private stamp = '';

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'map.json');
    this.dir = path.join(dataDir, 'maps');
    this.restore();
    this.reload();
  }

  /** The folder custom maps go in. */
  get folder(): string {
    return this.dir;
  }

  openFolder(): void {
    if (!existsSync(this.dir)) {
      try {
        mkdirSync(this.dir, { recursive: true });
      } catch {
        /* ignore */
      }
    }
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    execFile(cmd, [this.dir], () => {});
  }

  state(): MapState {
    const pick = this.pick();
    // Who picked it, while it's what they picked (not the office, while their map won't load).
    return { pick, custom: this.custom, ...(this.saved?.pick === pick ? { by: this.saved.by, at: this.saved.at } : {}) };
  }

  /** The map everyone's on: the one picked, while it's there to be had. */
  pick(): string {
    const p = this.saved?.pick;
    return p && isMapChoice(p, this.custom) ? p : OFFICE_MAP;
  }

  /** Where everything is on the building's map. */
  plan(): MapPlan {
    return planOf(this.pick(), this.custom);
  }

  /** False when there's no such map (or it won't load). Read the folder first (reload), so a map just added counts. */
  set(pick: string, by: string): boolean {
    if (!isMapChoice(pick, this.custom)) return false;
    this.saved = { pick, by, at: Date.now() };
    this.persist();
    return true;
  }

  /**
   * Moves (or turns) a prop of the map everyone's on, in that map's own JSON file (never a built-in
   * or the office: they have no file to write). Writes the file and reads the folder again, so every
   * browser gets the moved prop at once; puts the file back as it was if what it wrote won't load.
   * Returns why not, or undefined when it went in.
   */
  moveProp(index: number, patch: { x: number; z: number; y?: number; rotY?: number }): string | undefined {
    const pick = this.pick();
    const mine = this.custom.find((m) => m.config?.id === pick);
    if (!mine) return 'Only a map of your own can be edited: this one is built into the office';
    const file = path.join(this.dir, mine.file);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      return `The map file can't be read (${(e as Error).message})`;
    }
    let json: { props?: Record<string, unknown>[] };
    try {
      json = JSON.parse(text) as typeof json;
    } catch (e) {
      return `The map file isn't valid JSON (${(e as Error).message})`;
    }
    if (!Array.isArray(json.props) || !Number.isInteger(index) || index < 0 || index >= json.props.length) {
      return 'That item isn’t in the map file (a map that extends another keeps its own list: copy the whole map to edit it)';
    }
    const prop = json.props[index]!;
    prop.x = patch.x;
    prop.z = patch.z;
    if (patch.y !== undefined) prop.y = patch.y;
    if (patch.rotY !== undefined) prop.rotY = patch.rotY;
    try {
      // Same shape the file already had: two spaces, one prop per line for props keeps diffs readable.
      writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
    } catch (e) {
      return `Couldn't write the map file (${(e as Error).message})`;
    }
    this.reload();
    const after = this.custom.find((m) => m.file === mine.file);
    if (after?.error || this.pick() !== pick) {
      try {
        writeFileSync(file, text);
      } catch {
        // nothing more to do
      }
      this.reload();
      return after?.error ?? 'That move puts something outside the map, or in the way';
    }
    return undefined;
  }

  /** Reads the custom maps again; true if anything in the folder changed. */
  reload(): boolean {
    let names: string[] = [];
    let extra: string[] = [];
    try {
      names = readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      extra = names.slice(MAX_FILES);
      names = names.slice(0, MAX_FILES);
    } catch {
      // no folder: no maps of your own
    }
    const stats = names.map((f) => {
      try {
        const s = statSync(path.join(this.dir, f));
        return { f, size: s.size, mtime: s.mtimeMs };
      } catch {
        return { f, size: -1, mtime: 0 };
      }
    });
    const stamp = JSON.stringify([stats, extra]);
    if (stamp === this.stamp) return false;
    this.stamp = stamp;
    const files = stats.map(({ f, size }) => {
      if (size > MAX_BYTES) return { file: f, json: undefined, error: `it's over ${MAX_BYTES / 1024} KB` };
      try {
        return { file: f, json: JSON.parse(readFileSync(path.join(this.dir, f), 'utf8')) as unknown };
      } catch (e) {
        return { file: f, json: undefined, error: `it isn't valid JSON (${(e as Error).message})` };
      }
    });
    const checked = checkCustomMaps(files.filter((f) => !f.error));
    this.custom = files.map((f) => (f.error ? { file: f.file, error: f.error } : checked.find((c) => c.file === f.file)!));
    for (const f of extra) this.custom.push({ file: f, error: `only the first ${MAX_FILES} maps in the folder are read` });
    return true;
  }

  private restore() {
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>;
      if (typeof s.pick === 'string') this.saved = { pick: s.pick, by: typeof s.by === 'string' ? s.by : 'someone', at: typeof s.at === 'number' ? s.at : 0 };
    } catch {
      // never set: the office
    }
  }

  private persist() {
    try {
      writeFileSync(this.file, JSON.stringify(this.saved ?? {}, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
