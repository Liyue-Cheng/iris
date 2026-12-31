export interface DocumentNavigationTarget {
  id: number;
  path: string;
  generation: number;
  fragment: string;
  sourceOffset?: number;
}
let sequence = 0;
let target: DocumentNavigationTarget | null = null;
let pending: Omit<DocumentNavigationTarget, 'generation'> | null = null;
const subscribers = new Set<() => void>();

function emit(): void {
  subscribers.forEach((subscriber) => subscriber());
}

export const documentNavigationStore = {
  subscribe(listener: () => void): () => void {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  },

  get(): DocumentNavigationTarget | null {
    return target;
  },

  jumpToSource(path: string, generation: number, sourceOffset: number): void {
    pending = null;
    target = { id: ++sequence, path, generation, fragment: '', sourceOffset };
    emit();
  },

  /** Reserve the destination before an asynchronous save/read can mount its editor. */
  begin(path: string, fragment: string): number {
    const id = ++sequence;
    pending = { id, path, fragment };
    target = null;
    emit();
    return id;
  },

  getPending(path: string): boolean {
    return pending?.path === path;
  },

  activate(id: number, generation: number): boolean {
    if (pending?.id !== id) return false;
    target = { ...pending, generation };
    pending = null;
    emit();
    return true;
  },

  consume(expected: DocumentNavigationTarget): boolean {
    if (target?.id !== expected.id) return false;
    target = null;
    emit();
    return true;
  },

  clear(): void {
    if (!target && !pending) return;
    pending = null;
    target = null;
    emit();
  },
};
