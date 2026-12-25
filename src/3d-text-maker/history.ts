export interface HistoryEntry<T> {
  label: string;
  state: T;
}

export interface HistoryListItem {
  index: number;
  label: string;
  current: boolean;
}

export class SnapshotHistory<T> {
  private entries: HistoryEntry<T>[] = [];
  private index = 0;
  private readonly clone: (state: T) => T;
  private readonly maxEntries: number;

  constructor(initialState: T, clone: (state: T) => T, maxEntries = 100, initialLabel = 'New Document') {
    this.clone = clone;
    this.maxEntries = maxEntries;
    this.entries = [{ label: initialLabel, state: clone(initialState) }];
  }

  get canUndo(): boolean {
    return this.index > 0;
  }

  get canRedo(): boolean {
    return this.index < this.entries.length - 1;
  }

  get currentIndex(): number {
    return this.index;
  }

  get currentLabel(): string {
    return this.entries[this.index]?.label ?? '';
  }

  /** True once any edit has been recorded, even if the user undid back to the initial state. */
  get hasChanges(): boolean {
    return this.entries.length > 1;
  }

  checkpoint(label: string, state: T): void {
    if (this.index < this.entries.length - 1) {
      this.entries.splice(this.index + 1);
    }
    this.entries.push({ label, state: this.clone(state) });
    this.index = this.entries.length - 1;
    if (this.entries.length > this.maxEntries) {
      const removeCount = this.entries.length - this.maxEntries;
      this.entries.splice(0, removeCount);
      this.index -= removeCount;
      this.index = Math.max(0, this.index);
    }
  }

  undo(): HistoryEntry<T> | null {
    if (!this.canUndo) return null;
    this.index -= 1;
    const entry = this.entries[this.index];
    return { label: entry.label, state: this.clone(entry.state) };
  }

  redo(): HistoryEntry<T> | null {
    if (!this.canRedo) return null;
    this.index += 1;
    const entry = this.entries[this.index];
    return { label: entry.label, state: this.clone(entry.state) };
  }

  jumpTo(index: number): HistoryEntry<T> | null {
    if (index < 0 || index >= this.entries.length) return null;
    this.index = index;
    const entry = this.entries[index];
    return { label: entry.label, state: this.clone(entry.state) };
  }

  /** Drops all history entries after `index` and returns the entry at that index. */
  rollbackTo(index: number): HistoryEntry<T> | null {
    if (index < 0 || index >= this.entries.length) return null;
    this.entries.splice(index + 1);
    this.index = index;
    const entry = this.entries[index];
    return { label: entry.label, state: this.clone(entry.state) };
  }

  list(): HistoryListItem[] {
    return this.entries.map((entry, i) => ({
      index: i,
      label: entry.label,
      current: i === this.index,
    }));
  }
}
