/** How many finished jobs the history keeps by default. */
export const HISTORY_SIZE = 50;

/** The most recent finished jobs, newest first, never more than `capacity`. */
export class JobHistory<T> {
  readonly #jobs: T[] = [];

  constructor(readonly capacity = HISTORY_SIZE) {}

  /** Adds a job as the newest one, dropping the oldest when the history is full. */
  add(job: T): void {
    this.#jobs.unshift(job);
    if (this.#jobs.length > this.capacity) this.#jobs.length = this.capacity;
  }

  /** The jobs, newest first. A copy: changing it does not change the history. */
  list(): T[] {
    return [...this.#jobs];
  }
}
