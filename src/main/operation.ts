export class BusyError extends Error {
  constructor() {
    super('EVA is already processing a request');
    this.name = 'BusyError';
  }
}

export class SingleFlight {
  private active?: AbortController;

  get busy(): boolean {
    return this.active !== undefined;
  }

  async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.active) throw new BusyError();
    const controller = new AbortController();
    this.active = controller;
    try {
      return await work(controller.signal);
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }

  stop(reason = 'Stopped by user'): void {
    // Release the logical slot immediately. Network operations may take time
    // to unwind after AbortSignal; they must not block the NEXT utterance.
    const previous = this.active;
    this.active = undefined;
    previous?.abort(new DOMException(reason, 'AbortError'));
  }
}
